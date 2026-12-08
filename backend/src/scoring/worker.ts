/**
 * Live scoring loop.
 *
 * Every merged reading (the same rows sent to ingest) goes into an in-memory
 * ring buffer per machine, so scoring never races the 1.5 s DB flush. Every
 * `intervalMs`, each available machine with at least `minRows` buffered rows
 * gets its last `windowS` seconds POSTed to the scorer's /score. Results newer
 * than the last stored one (and past the smoothing warm-up) are stored and the
 * newest is broadcast.
 *
 * Scorer down -> state 'down', exponential backoff 5 s -> 30 s, never throws,
 * recovers on its own. A machine reset clears that machine's buffer and
 * lastScoredTs so failed readings don't leak into the new healthy period.
 */
import type { HealthResult, LiveReading, ScorerState } from '../types';
import { RingBuffer } from './ringBuffer';

export interface ScoreMachine {
  id: number;
  name: string;
  available: boolean;
  speedFactor: number | null;
  /** Sensor keys the model uses for this machine. */
  features: string[];
  profile?: string;
}

/** One result row of the scorer's /score v2 contract. */
export interface ScorerResult {
  ts: string;
  anomaly_score: number;
  if_health: number;
  early_warning: boolean;
  md_score: number | null;
  health_pct: number;
  failure_risk: number;
  contributions: Record<string, number> | null;
  deviation_sigma: Record<string, number> | null;
  warmup?: boolean;
}

export interface ScorerResponse {
  /** 'ready' (scored) or 'untrained' (no model for this machine yet: nothing to store). */
  status?: 'ready' | 'untrained';
  model_version: string | null;
  results: ScorerResult[];
  latest?: { ttf_wall_s: number | null; ttf_real_s: number | null; rul_low_s?: number | null; rul_high_s?: number | null; rul_model?: string | null; rul_source?: 'history' | 'window' | null };
}

export interface WorkerOptions {
  scorerUrl: string;
  intervalMs: number;
  minRows: number;
  windowS: number;
  timeoutMs: number;
  capacity?: number;
  /** Most /score requests in flight at once (default 4). */
  concurrency?: number;
  getMachines: () => ScoreMachine[];
  store: (rows: HealthResult[]) => Promise<void>;
  onHealth: (latest: HealthResult) => void;
  /** Every stored row in time order (the alert engine evaluates AI rules on each one). */
  onStored?: (rows: HealthResult[]) => void;
  onScorerState: (state: ScorerState) => void;
  /** Model status per machine, from each answer. */
  onModel?: (machineId: number, status: 'ready' | 'untrained', version: string | null) => void;
  /** Model features per machine (rows missing any of them are not buffered). */
  featuresFor?: (machineId: number) => string[];
  /** Downsampled health history since the last reset (10-minute bucket means), sent for real-speed RUL. */
  historyFor?: (machineId: number) => { ts: string; health_pct: number }[];
  historyBucketS?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  log?: (msg: string) => void;
}

const BACKOFF_MIN_MS = 5_000;
const BACKOFF_MAX_MS = 30_000;

export function toHealthResult(
  machineId: number,
  r: ScorerResult,
  modelVersion: string | null,
  ttfRealS: number | null,
  band: { low: number | null; high: number | null } = { low: null, high: null },
  source: 'history' | 'window' | null = null,
): HealthResult {
  return {
    machineId,
    ts: new Date(r.ts).toISOString(),
    anomalyScore: r.anomaly_score,
    ifHealth: r.if_health,
    earlyWarning: r.early_warning,
    mdScore: r.md_score,
    healthPct: r.health_pct,
    failureRisk: r.failure_risk,
    contributions: r.contributions,
    deviationSigma: r.deviation_sigma,
    ttfRealS,
    rulLowS: ttfRealS == null ? null : band.low,
    rulHighS: ttfRealS == null ? null : band.high,
    rulSource: ttfRealS == null ? null : source,
    modelVersion,
  };
}

/** Results that are newer than `lastTs` (ms) and past the smoothing warm-up. */
export function newResults(results: ScorerResult[], lastTs: number | undefined): ScorerResult[] {
  return results.filter((r) => !r.warmup && (lastTs === undefined || new Date(r.ts).getTime() > lastTs));
}

/** The scorer could not be reached or answered 5xx: counts towards "scorer down". */
export class ScorerUnreachableError extends Error {}

export class ScoringWorker {
  private buffers = new Map<number, RingBuffer<LiveReading>>();
  private lastScoredTs = new Map<number, number>();
  /** Bumped on reset so an in-flight request for the old period is discarded. */
  private epoch = new Map<number, number>();
  private latest = new Map<number, HealthResult>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private state: ScorerState = 'unknown';
  private stateSince: number;
  private backoffMs = 0;
  private nextAttemptAt = 0;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;
  private readonly capacity: number;

  constructor(private readonly opts: WorkerOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? ((m) => console.log(m));
    this.capacity = opts.capacity ?? 600;
    this.stateSince = this.now();
  }

  start(): void {
    this.timer = setInterval(() => void this.tick(), this.opts.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  getState(): ScorerState {
    return this.state;
  }

  /** Milliseconds the scorer has been in its current state. */
  stateAgeMs(): number {
    return this.now() - this.stateSince;
  }

  getLatest(machineId: number): HealthResult | undefined {
    return this.latest.get(machineId);
  }

  bufferSize(machineId: number): number {
    return this.buffers.get(machineId)?.size ?? 0;
  }

  /** Feed one merged reading. Rows with bad quality or missing values are skipped. */
  push(r: LiveReading): void {
    if (r.quality > 1) return;
    const feats = this.opts.featuresFor?.(r.machineId) ?? ['temperature', 'vibration', 'current', 'rpm'];
    const vals = (r.values ?? r) as Record<string, unknown>;
    if (!feats.length || feats.some((f) => typeof vals[f] !== 'number')) return;
    let buf = this.buffers.get(r.machineId);
    if (!buf) {
      buf = new RingBuffer<LiveReading>(this.capacity);
      this.buffers.set(r.machineId, buf);
    }
    const last = buf.last();
    if (last && last.ts >= r.ts) return; // keep strictly increasing timestamps
    buf.push(r);
  }

  /** Seed a machine's buffer (e.g. from the DB at start-up). */
  seed(machineId: number, rows: LiveReading[]): void {
    for (const r of rows) this.push({ ...r, machineId });
  }

  /** The machine's part was replaced: forget its history. */
  reset(machineId: number): void {
    this.buffers.get(machineId)?.clear();
    this.lastScoredTs.delete(machineId);
    this.latest.delete(machineId);
    this.epoch.set(machineId, (this.epoch.get(machineId) ?? 0) + 1);
  }

  /**
   * Score machines with at most `concurrency` requests in flight (default 4). Sending every machine at once makes
   * the requests queue inside the scorer past the timeout: with 50 pumps the load test saw every request time out
   * while the scorer still did all the work. If the scorer is unreachable for a whole first batch (and nothing
   * succeeded), the rest of the pass is skipped instead of timing out machine by machine.
   */
  private async scoreAll(machines: ScoreMachine[]): Promise<PromiseSettledResult<void>[]> {
    const limit = Math.max(1, this.opts.concurrency ?? 4);
    const out: PromiseSettledResult<void>[] = [];
    let next = 0;
    let ok = 0;
    let unreachable = 0;
    const lane = async () => {
      while (next < machines.length) {
        if (ok === 0 && unreachable > 0) return; // scorer down: let the batch in flight finish, start no more
        const m = machines[next++];
        try {
          await this.scoreMachine(m);
          out.push({ status: 'fulfilled', value: undefined });
          ok++;
        } catch (reason) {
          out.push({ status: 'rejected', reason });
          if (reason instanceof ScorerUnreachableError) unreachable++;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, machines.length) }, lane));
    return out;
  }

  /** One scoring pass. Skipped if the previous one is still running or the scorer is in backoff. */
  async tick(): Promise<void> {
    if (this.running) return;
    if (this.now() < this.nextAttemptAt) return;
    this.running = true;
    try {
      const due = this.opts
        .getMachines()
        .filter((m) => m.available && m.features.length > 0 && this.bufferSize(m.id) >= this.opts.minRows);
      if (!due.length) return;
      const settled = await this.scoreAll(due);
      const unreachable = settled.filter((s) => s.status === 'rejected' && s.reason instanceof ScorerUnreachableError);
      for (const s of settled) {
        if (s.status === 'rejected' && !unreachable.includes(s)) this.log(`[scoring] ${(s.reason as Error).message}`);
      }
      if (unreachable.length === settled.length) {
        this.setState('down');
        this.backoffMs = this.backoffMs ? Math.min(BACKOFF_MAX_MS, this.backoffMs * 2) : BACKOFF_MIN_MS;
        this.nextAttemptAt = this.now() + this.backoffMs;
        this.log(`[scoring] scorer unreachable (${(unreachable[0] as PromiseRejectedResult).reason?.message}); retry in ${this.backoffMs / 1000}s`);
      } else {
        this.backoffMs = 0;
        this.nextAttemptAt = 0;
        this.setState('up');
      }
    } finally {
      this.running = false;
    }
  }

  private setState(s: ScorerState): void {
    if (s === this.state) return;
    this.state = s;
    this.stateSince = this.now();
    this.opts.onScorerState(s);
  }

  private async scoreMachine(m: ScoreMachine): Promise<void> {
    const buf = this.buffers.get(m.id)!;
    const rows = buf.toArray();
    const cutoff = new Date(rows[rows.length - 1].ts).getTime() - this.opts.windowS * 1000;
    const window = rows.filter((r) => new Date(r.ts).getTime() > cutoff);
    const epoch = this.epoch.get(m.id) ?? 0;

    const body = {
      machine: m.name,
      machine_id: m.id,
      profile: m.profile,
      features: m.features,
      speed_factor: m.speedFactor ?? undefined,
      readings: window.map((r) => {
        const vals = (r.values ?? r) as Record<string, unknown>;
        return { ts: r.ts, ...Object.fromEntries(m.features.map((f) => [f, vals[f]])) };
      }),
    };
    const history = this.opts.historyFor?.(m.id);
    if (history?.length) Object.assign(body, { health_history: history, history_bucket_s: this.opts.historyBucketS ?? 600 });
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), this.opts.timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.opts.scorerUrl}/score`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (err) {
      throw new ScorerUnreachableError(`${m.name}: ${(err as Error).name === 'AbortError' ? 'timeout' : (err as Error).message}`);
    } finally {
      clearTimeout(t);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const msg = `${m.name}: /score ${res.status} ${text.slice(0, 200)}`;
      throw res.status >= 500 ? new ScorerUnreachableError(msg) : new Error(msg);
    }
    const out = (await res.json()) as ScorerResponse;
    if ((this.epoch.get(m.id) ?? 0) !== epoch) return; // machine was reset meanwhile
    if (out.status === 'untrained') {
      this.opts.onModel?.(m.id, 'untrained', null);
      return;
    }
    this.opts.onModel?.(m.id, 'ready', out.model_version);

    const fresh = newResults(out.results, this.lastScoredTs.get(m.id));
    if (!fresh.length) return;
    const ttf = out.latest?.ttf_real_s ?? null;
    const band = { low: out.latest?.rul_low_s ?? null, high: out.latest?.rul_high_s ?? null };
    const rowsOut = fresh.map((r, i) => (i === fresh.length - 1 ? toHealthResult(m.id, r, out.model_version, ttf, band, out.latest?.rul_source ?? null) : toHealthResult(m.id, r, out.model_version, null)));
    await this.opts.store(rowsOut);
    const newest = rowsOut[rowsOut.length - 1];
    this.lastScoredTs.set(m.id, new Date(newest.ts).getTime());
    this.latest.set(m.id, newest);
    this.opts.onStored?.(rowsOut);
    this.opts.onHealth(newest);
  }
}
