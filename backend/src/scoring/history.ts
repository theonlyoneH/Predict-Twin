/**
 * Downsampled health history per machine (real-speed remaining useful life).
 *
 * The scoring window is a few minutes. At real speed that holds no wear trend, so every stored health row is also
 * added to a 10-minute bucket (mean, min, count). The buckets since the machine's last reset are sent to the scorer
 * with each /score call; the scorer fits RUL on them when they show a trend. Buckets are persisted in
 * health_history (migration 010) and seeded from there at start-up.
 *
 * Bucket boundaries are aligned to 2000-01-01 UTC, like Postgres date_bin and the scorer's merge_history().
 */
import type { HealthResult } from '../types';

export const HISTORY_BUCKET_S = 600;
const ORIGIN_MS = Date.UTC(2000, 0, 1);

export interface HistoryBucket {
  /** Bucket start, ms since epoch. */
  ts: number;
  sum: number;
  min: number;
  n: number;
}

/** What one stored batch adds to each bucket (the delta to upsert into health_history). */
export interface HistoryDelta extends HistoryBucket {
  machineId: number;
}

export interface HistoryPoint {
  ts: string;
  health_pct: number;
}

export function bucketStart(tsMs: number, bucketS = HISTORY_BUCKET_S): number {
  const step = bucketS * 1000;
  return ORIGIN_MS + Math.floor((tsMs - ORIGIN_MS) / step) * step;
}

export class HealthHistory {
  private buckets = new Map<number, HistoryBucket[]>();

  constructor(
    readonly bucketS = HISTORY_BUCKET_S,
    /** Buckets kept per machine (default 4320 = 30 days of 10-minute buckets). */
    readonly maxBuckets = 4320,
  ) {}

  /** Add stored health rows; returns the per-bucket deltas to persist. Rows without health are ignored. */
  add(rows: HealthResult[]): HistoryDelta[] {
    const deltas = new Map<string, HistoryDelta>();
    for (const r of rows) {
      if (r.healthPct == null || !Number.isFinite(r.healthPct)) continue;
      const ts = bucketStart(Date.parse(r.ts), this.bucketS);
      const key = `${r.machineId}:${ts}`;
      const d = deltas.get(key);
      if (d) {
        d.sum += r.healthPct;
        d.min = Math.min(d.min, r.healthPct);
        d.n += 1;
      } else {
        deltas.set(key, { machineId: r.machineId, ts, sum: r.healthPct, min: r.healthPct, n: 1 });
      }
    }
    for (const d of deltas.values()) this.merge(d.machineId, d);
    return [...deltas.values()];
  }

  /** Load persisted buckets (oldest first) for one machine, replacing what is in memory. */
  seed(machineId: number, buckets: HistoryBucket[]): void {
    const list = [...buckets].sort((a, b) => a.ts - b.ts);
    this.buckets.set(machineId, list.slice(-this.maxBuckets));
  }

  /** The machine's part was replaced: its wear trend starts again. */
  reset(machineId: number): void {
    this.buckets.delete(machineId);
  }

  size(machineId: number): number {
    return this.buckets.get(machineId)?.length ?? 0;
  }

  /** Bucket means, oldest first, in the scorer's health_history format. */
  points(machineId: number): HistoryPoint[] {
    return (this.buckets.get(machineId) ?? []).map((b) => ({ ts: new Date(b.ts).toISOString(), health_pct: b.sum / b.n }));
  }

  private merge(machineId: number, d: HistoryBucket): void {
    let list = this.buckets.get(machineId);
    if (!list) {
      list = [];
      this.buckets.set(machineId, list);
    }
    const last = list[list.length - 1];
    if (last && last.ts === d.ts) {
      last.sum += d.sum;
      last.min = Math.min(last.min, d.min);
      last.n += d.n;
      return;
    }
    if (last && d.ts < last.ts) {
      // late rows (rare): find the bucket or insert in order
      const i = list.findIndex((b) => b.ts >= d.ts);
      if (list[i].ts === d.ts) {
        list[i].sum += d.sum;
        list[i].min = Math.min(list[i].min, d.min);
        list[i].n += d.n;
      } else list.splice(i, 0, { ts: d.ts, sum: d.sum, min: d.min, n: d.n });
    } else list.push({ ts: d.ts, sum: d.sum, min: d.min, n: d.n });
    if (list.length > this.maxBuckets) list.splice(0, list.length - this.maxBuckets);
  }
}
