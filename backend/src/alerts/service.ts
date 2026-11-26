/**
 * Thin I/O layer around the pure AlertEngine: persists raise/resolve events in
 * `alerts`, broadcasts them over WebSocket, posts raised alerts to an optional
 * webhook, runs the 1 s system-rule timer and handles ack/resolve/reset.
 *
 * DB writes go through one promise chain so a raise and its resolve can never
 * race each other.
 */
import { QueryTypes } from 'sequelize';
import { sequelize } from '../models';
import type { AlertDto, AlertSeverity, AlertStatus, HealthResult, LiveReading, MachineStatus, ScorerState, WsMessage } from '../types';
import { AlertEngine, type EngineEvent } from './engine';
import { BASE_RULES, RULES_BY_ID, type Rule, type SystemSample } from './rules';

const STALE_AFTER_MS = 10_000;
const SEVERITY_RANK: Record<AlertSeverity, number> = { info: 0, warning: 1, critical: 2 };

interface AlertRow {
  id: string;
  machine_id: number;
  rule_id: string;
  severity: AlertSeverity;
  status: AlertStatus;
  source: AlertDto['source'];
  message: string;
  value: number | null;
  threshold: number | null;
  raised_at: Date;
  acknowledged_at: Date | null;
  acknowledged_by: string | null;
  resolved_at: Date | null;
  resolved_reason: string | null;
}

export function rowToAlert(r: AlertRow): AlertDto {
  const iso = (d: Date | null) => (d ? new Date(d).toISOString() : null);
  return {
    id: Number(r.id),
    machineId: r.machine_id,
    ruleId: r.rule_id,
    severity: r.severity,
    status: r.status,
    source: r.source,
    message: r.message,
    value: r.value,
    threshold: r.threshold,
    raisedAt: new Date(r.raised_at).toISOString(),
    acknowledgedAt: iso(r.acknowledged_at),
    acknowledgedBy: r.acknowledged_by,
    resolvedAt: iso(r.resolved_at),
    resolvedReason: r.resolved_reason,
  };
}

export class AlertNotFound extends Error {}
export class AlertAlreadyResolved extends Error {}

export interface AlertServiceDeps {
  broadcast: (msg: WsMessage) => void;
  statuses: () => MachineStatus[];
  scorerState: () => ScorerState;
  webhookUrl?: string | null;
  /** Plant-limit rules of a machine (from its sensor config). */
  thresholdRules?: (machineId: number) => Rule[];
}

export class AlertService {
  readonly engine = new AlertEngine(BASE_RULES);
  private chain: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;
  private startedAt = Date.now();

  constructor(private readonly deps: AlertServiceDeps) {}

  /** Load open alerts so a restart doesn't raise duplicates, then start the system-rule timer. */
  async start(): Promise<void> {
    const open = await sequelize.query<{ machine_id: number; rule_id: string }>(
      `SELECT machine_id, rule_id FROM alerts WHERE status <> 'resolved'`,
      { type: QueryTypes.SELECT },
    );
    for (const a of open) this.engine.markOpen(a.machine_id, a.rule_id);
    if (open.length) console.log(`[alerts] ${open.length} open alert(s) loaded`);
    this.timer = setInterval(() => this.systemTick(), 1000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Waits until queued DB writes are done (tests, shutdown). */
  flush(): Promise<unknown> {
    return this.chain;
  }

  // ---- inputs ----------------------------------------------------------------

  onHealth(h: HealthResult): void {
    this.handle(this.engine.evaluate(h.machineId, 'health', h, Date.parse(h.ts)));
  }

  onReading(r: LiveReading): void {
    const rules = this.deps.thresholdRules?.(r.machineId) ?? [...RULES_BY_ID.values()].filter((x) => x.input === 'reading');
    this.handle(this.engine.evaluate(r.machineId, 'reading', r, Date.parse(r.ts), rules));
  }

  private ruleFor(machineId: number, ruleId: string): Rule | undefined {
    return this.deps.thresholdRules?.(machineId).find((x) => x.id === ruleId) ?? RULES_BY_ID.get(ruleId);
  }

  systemTick(now = Date.now()): void {
    const scorerDown = this.deps.scorerState() === 'down';
    for (const s of this.deps.statuses()) {
      if (!s.available) continue;
      const last = s.lastReadingAt ? Date.parse(s.lastReadingAt) : this.startedAt;
      const sample: SystemSample = {
        ts: new Date(now).toISOString(),
        stale: s.connected && now - last > STALE_AFTER_MS,
        scorerDown,
      };
      this.handle(this.engine.evaluate(s.machineId, 'system', sample, now));
    }
  }

  /** Part replaced: resolve everything open for the machine and restart its rules. */
  onReset(machineId: number): Promise<AlertDto[]> {
    this.engine.resetMachine(machineId);
    return this.enqueue(async () => {
      const rows = await sequelize.query<AlertRow>(
        `UPDATE alerts SET status = 'resolved', resolved_at = now(), resolved_reason = 'reset'
         WHERE machine_id = :m AND status <> 'resolved' RETURNING *`,
        { replacements: { m: machineId }, type: QueryTypes.SELECT },
      );
      const alerts = rows.map(rowToAlert);
      for (const a of alerts) this.deps.broadcast({ type: 'alert', machineId, event: 'resolved', alert: a });
      if (alerts.length) console.log(`[alerts] machine ${machineId} reset: ${alerts.length} alert(s) resolved`);
      return alerts;
    });
  }

  // ---- operator actions --------------------------------------------------------

  acknowledge(id: number, by: string): Promise<AlertDto> {
    return this.enqueue(async () => {
      const cur = await this.byId(id);
      if (cur.status === 'resolved') throw new AlertAlreadyResolved(`alert ${id} is already resolved`);
      if (cur.status === 'acknowledged') return cur;
      const [row] = await sequelize.query<AlertRow>(
        `UPDATE alerts SET status = 'acknowledged', acknowledged_at = now(), acknowledged_by = :by
         WHERE id = :id AND status = 'active' RETURNING *`,
        { replacements: { id, by }, type: QueryTypes.SELECT },
      );
      const a = row ? rowToAlert(row) : await this.byId(id);
      this.deps.broadcast({ type: 'alert', machineId: a.machineId, event: 'acknowledged', alert: a });
      return a;
    });
  }

  resolve(id: number): Promise<AlertDto> {
    return this.enqueue(async () => {
      const cur = await this.byId(id);
      if (cur.status === 'resolved') throw new AlertAlreadyResolved(`alert ${id} is already resolved`);
      const [row] = await sequelize.query<AlertRow>(
        `UPDATE alerts SET status = 'resolved', resolved_at = now(), resolved_reason = 'manual'
         WHERE id = :id AND status <> 'resolved' RETURNING *`,
        { replacements: { id }, type: QueryTypes.SELECT },
      );
      const a = rowToAlert(row);
      this.engine.markClosed(a.machineId, a.ruleId);
      this.deps.broadcast({ type: 'alert', machineId: a.machineId, event: 'resolved', alert: a });
      return a;
    });
  }

  // ---- queries -----------------------------------------------------------------

  async byId(id: number): Promise<AlertDto> {
    const [row] = await sequelize.query<AlertRow>(`SELECT * FROM alerts WHERE id = :id`, {
      replacements: { id },
      type: QueryTypes.SELECT,
    });
    if (!row) throw new AlertNotFound(`alert ${id} not found`);
    return rowToAlert(row);
  }

  async list(opts: { statuses?: AlertStatus[]; machineId?: number; limit: number; from?: Date | null }): Promise<AlertDto[]> {
    const where: string[] = [];
    const rep: Record<string, unknown> = { limit: opts.limit };
    if (opts.statuses?.length) {
      where.push('status IN (:statuses)');
      rep.statuses = opts.statuses;
    }
    if (opts.from) {
      where.push('raised_at >= :from');
      rep.from = opts.from;
    }
    if (opts.machineId) {
      where.push('machine_id = :machineId');
      rep.machineId = opts.machineId;
    }
    const rows = await sequelize.query<AlertRow>(
      `SELECT * FROM alerts ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY raised_at DESC, id DESC LIMIT :limit`,
      { replacements: rep, type: QueryTypes.SELECT },
    );
    return rows.map(rowToAlert);
  }

  /** Alerts overlapping [from, to] for chart markers. */
  async forMachine(machineId: number, from: Date, to: Date): Promise<AlertDto[]> {
    const rows = await sequelize.query<AlertRow>(
      `SELECT * FROM alerts WHERE machine_id = :m AND raised_at <= :to AND (resolved_at IS NULL OR resolved_at >= :from)
       ORDER BY raised_at ASC LIMIT 5000`,
      { replacements: { m: machineId, from, to }, type: QueryTypes.SELECT },
    );
    return rows.map(rowToAlert);
  }

  async summary(machineIds: number[]): Promise<Map<number, { count: number; highest: AlertSeverity | null }>> {
    if (!machineIds.length) return new Map();
    const rows = await sequelize.query<{ machine_id: number; severity: AlertSeverity; n: string }>(
      `SELECT machine_id, severity, count(*) AS n FROM alerts
       WHERE status <> 'resolved' AND machine_id IN (:ids) GROUP BY 1, 2`,
      { replacements: { ids: machineIds }, type: QueryTypes.SELECT },
    );
    const out = new Map<number, { count: number; highest: AlertSeverity | null }>();
    for (const r of rows) {
      const cur = out.get(r.machine_id) ?? { count: 0, highest: null };
      cur.count += Number(r.n);
      if (!cur.highest || SEVERITY_RANK[r.severity] > SEVERITY_RANK[cur.highest]) cur.highest = r.severity;
      out.set(r.machine_id, cur);
    }
    return out;
  }

  // ---- internals -----------------------------------------------------------------

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn);
    this.chain = p.catch(() => undefined);
    return p;
  }

  private handle(events: EngineEvent[]): void {
    for (const e of events) {
      this.enqueue(() => (e.type === 'raise' ? this.persistRaise(e) : this.persistResolve(e))).catch((err) =>
        console.error(`[alerts] ${e.type} ${e.ruleId} for machine ${e.machineId} failed:`, (err as Error).message),
      );
    }
  }

  private async persistRaise(e: Extract<EngineEvent, { type: 'raise' }>): Promise<void> {
    const rule = this.ruleFor(e.machineId, e.ruleId);
    if (!rule) return;
    const [row] = await sequelize.query<AlertRow>(
      `INSERT INTO alerts (machine_id, rule_id, severity, source, message, value, threshold, raised_at)
       VALUES (:m, :rule, :sev, :src, :msg, :value, :thr, :ts)
       ON CONFLICT (machine_id, rule_id) WHERE status <> 'resolved' DO NOTHING
       RETURNING *`,
      {
        replacements: {
          m: e.machineId,
          rule: rule.id,
          sev: rule.severity,
          src: rule.source,
          msg: rule.message(e.value),
          value: e.value,
          thr: rule.threshold,
          ts: new Date(e.ts),
        },
        type: QueryTypes.SELECT,
      },
    );
    if (!row) return; // already open in the DB (e.g. after a restart)
    const alert = rowToAlert(row);
    console.log(`[alerts] raised ${alert.ruleId} (${alert.severity}) on machine ${alert.machineId}: ${alert.message}`);
    this.deps.broadcast({ type: 'alert', machineId: alert.machineId, event: 'raised', alert });
    void this.webhook(alert);
  }

  private async persistResolve(e: Extract<EngineEvent, { type: 'resolve' }>): Promise<void> {
    const rows = await sequelize.query<AlertRow>(
      `UPDATE alerts SET status = 'resolved', resolved_at = :ts, resolved_reason = 'auto'
       WHERE machine_id = :m AND rule_id = :rule AND status <> 'resolved' RETURNING *`,
      { replacements: { m: e.machineId, rule: e.ruleId, ts: new Date(e.ts) }, type: QueryTypes.SELECT },
    );
    for (const r of rows) {
      const alert = rowToAlert(r);
      console.log(`[alerts] resolved ${alert.ruleId} on machine ${alert.machineId} (auto)`);
      this.deps.broadcast({ type: 'alert', machineId: alert.machineId, event: 'resolved', alert });
    }
  }

  private async webhook(alert: AlertDto): Promise<void> {
    const url = this.deps.webhookUrl;
    if (!url) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 3000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(alert),
        signal: ctrl.signal,
      });
      if (!res.ok) console.warn(`[alerts] webhook answered ${res.status}`);
    } catch (err) {
      console.warn(`[alerts] webhook failed: ${(err as Error).message}`);
    } finally {
      clearTimeout(t);
    }
  }
}
