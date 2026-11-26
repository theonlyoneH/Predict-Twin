/**
 * Machine timeline: records resets, mode/speed changes and connection changes in
 * machine_events, and serves them merged with alert history (raised /
 * acknowledged / resolved) as one list for the dashboard's Events tab.
 */
import { QueryTypes } from 'sequelize';
import { sequelize } from './models';
import type { MachineStatus } from './types';

export type EventKind =
  | 'reset'
  | 'mode'
  | 'speed'
  | 'connection_lost'
  | 'connection_restored'
  | 'alert_raised'
  | 'alert_acknowledged'
  | 'alert_resolved'
  | 'model_trained';

export interface TimelineEvent {
  ts: string;
  kind: EventKind;
  title: string;
  detail: Record<string, unknown> | null;
  severity?: 'info' | 'warning' | 'critical';
  alertId?: number;
}

const MODE_TEXT: Record<string, string> = { normal: 'Normal', degrading: 'Degrading', failed: 'Failed' };

export class EventLog {
  private last = new Map<number, { mode: string | null; speed: number | null; connected: boolean; available: boolean }>();

  private lastReset = new Map<number, number>();

  record(machineId: number, kind: EventKind, detail: Record<string, unknown> | null = null): void {
    if (kind === 'reset') {
      // A reset is reported twice: by the API call and by the wear jumping back to 0.
      const prev = this.lastReset.get(machineId) ?? 0;
      if (Date.now() - prev < 10_000) return;
      this.lastReset.set(machineId, Date.now());
    }
    sequelize
      .query(`INSERT INTO machine_events (machine_id, kind, detail) VALUES (:m, :k, CAST(:d AS jsonb))`, {
        replacements: { m: machineId, k: kind, d: detail ? JSON.stringify(detail) : null },
      })
      .catch((err) => console.error('[events] insert failed', (err as Error).message));
  }

  /** Diff a status update against the previous one and record what changed. */
  onStatus(s: MachineStatus): void {
    const prev = this.last.get(s.machineId);
    this.last.set(s.machineId, { mode: s.mode, speed: s.speedFactor, connected: s.connected, available: s.available });
    if (!prev) return; // first status after start-up: nothing changed yet
    if (prev.connected && !s.connected) this.record(s.machineId, 'connection_lost');
    if (!prev.connected && s.connected) this.record(s.machineId, 'connection_restored');
    if (s.mode != null && prev.mode != null && s.mode !== prev.mode) this.record(s.machineId, 'mode', { from: prev.mode, to: s.mode });
    if (s.speedFactor != null && prev.speed != null && s.speedFactor !== prev.speed) {
      this.record(s.machineId, 'speed', { from: prev.speed, to: s.speedFactor });
    }
  }

  async timeline(machineId: number, limit: number): Promise<TimelineEvent[]> {
    const own = await sequelize.query<{ ts: Date; kind: EventKind; detail: Record<string, unknown> | null }>(
      `SELECT ts, kind, detail FROM machine_events WHERE machine_id = :m ORDER BY ts DESC LIMIT :limit`,
      { replacements: { m: machineId, limit }, type: QueryTypes.SELECT },
    );
    const alerts = await sequelize.query<{
      id: string;
      rule_id: string;
      severity: 'info' | 'warning' | 'critical';
      message: string;
      raised_at: Date;
      acknowledged_at: Date | null;
      acknowledged_by: string | null;
      resolved_at: Date | null;
      resolved_reason: string | null;
    }>(`SELECT * FROM alerts WHERE machine_id = :m ORDER BY raised_at DESC LIMIT :limit`, {
      replacements: { m: machineId, limit },
      type: QueryTypes.SELECT,
    });

    const out: TimelineEvent[] = own.map((e) => ({
      ts: new Date(e.ts).toISOString(),
      kind: e.kind,
      detail: e.detail,
      title:
        e.kind === 'reset'
          ? 'Part replaced (reset)'
          : e.kind === 'mode'
            ? `Mode ${MODE_TEXT[String(e.detail?.from)] ?? e.detail?.from} → ${MODE_TEXT[String(e.detail?.to)] ?? e.detail?.to}`
            : e.kind === 'speed'
              ? `Wear speed set to ${Number(e.detail?.to).toLocaleString()}×`
              : e.kind === 'connection_lost'
                ? 'Connection to the device lost'
                : e.kind === 'model_trained'
                  ? `Model trained on ${Number(e.detail?.rows).toLocaleString()} healthy readings`
                  : 'Connection restored',
    }));
    for (const a of alerts) {
      const id = Number(a.id);
      out.push({ ts: new Date(a.raised_at).toISOString(), kind: 'alert_raised', title: a.message, detail: { ruleId: a.rule_id }, severity: a.severity, alertId: id });
      if (a.acknowledged_at) {
        out.push({
          ts: new Date(a.acknowledged_at).toISOString(),
          kind: 'alert_acknowledged',
          title: `${a.rule_id} acknowledged${a.acknowledged_by ? ` by ${a.acknowledged_by}` : ''}`,
          detail: { ruleId: a.rule_id },
          alertId: id,
        });
      }
      if (a.resolved_at) {
        out.push({
          ts: new Date(a.resolved_at).toISOString(),
          kind: 'alert_resolved',
          title: `${a.rule_id} resolved (${a.resolved_reason ?? 'auto'})`,
          detail: { ruleId: a.rule_id, reason: a.resolved_reason },
          alertId: id,
        });
      }
    }
    return out.sort((x, y) => y.ts.localeCompare(x.ts)).slice(0, limit);
  }
}
