/**
 * Pure merger (no I/O): turns individual sensor updates into one row per
 * (machine, second of source timestamp), for any set of sensors per machine.
 *
 * - A row is emitted as soon as all of that machine's sensors for that second arrived.
 * - A row still incomplete after `timeoutMs` is emitted with the missing
 *   sensors forward-filled from that machine's last known value, and its
 *   quality raised to at least 1 (uncertain).
 * - quality = worst severity seen in the row: 0 good, 1 uncertain, 2 bad.
 */
export const PUMP_SENSORS = ['temperature', 'vibration', 'current', 'rpm'] as const;

export interface MergedRow {
  machineId: number;
  /** Unix seconds of the source timestamp. */
  sec: number;
  values: Record<string, number | null>;
  quality: number;
}

interface Bucket {
  machineId: number;
  sec: number;
  values: Record<string, number | null>;
  quality: number;
  firstSeen: number;
}

export const DEFAULT_BUCKET_TIMEOUT_MS = 2500;

export class Merger {
  private buckets = new Map<string, Bucket>();
  private lastKnown = new Map<number, Record<string, number | null>>();

  /** `keysFor(machineId)` lists the sensor keys that make a row complete for that machine. */
  constructor(
    private readonly keysFor: (machineId: number) => readonly string[],
    private readonly timeoutMs = DEFAULT_BUCKET_TIMEOUT_MS,
  ) {}

  /** Add one sensor value. Returns the row it completed, if any. */
  push(machineId: number, key: string, value: unknown, severity: number, ts: Date, nowMs = Date.now()): MergedRow | null {
    const keys = this.keysFor(machineId);
    if (!keys.includes(key)) return null;
    const sec = Math.floor(ts.getTime() / 1000);
    const k = `${machineId}:${sec}`;
    let b = this.buckets.get(k);
    if (!b) {
      b = { machineId, sec, values: {}, quality: 0, firstSeen: nowMs };
      this.buckets.set(k, b);
    }
    b.values[key] = typeof value === 'number' && Number.isFinite(value) ? value : null;
    b.quality = Math.max(b.quality, severity);
    return keys.every((s) => s in b!.values) ? this.emit(k, b) : null;
  }

  /** Emit every bucket older than the timeout, oldest first, forward-filling gaps. */
  flushStale(nowMs = Date.now()): MergedRow[] {
    const stale = [...this.buckets.entries()]
      .filter(([, b]) => nowMs - b.firstSeen > this.timeoutMs)
      .sort(([, a], [, b]) => a.sec - b.sec || a.machineId - b.machineId);
    return stale.map(([k, b]) => {
      const known = this.lastKnown.get(b.machineId) ?? {};
      for (const s of this.keysFor(b.machineId)) {
        if (!(s in b.values)) {
          b.values[s] = known[s] ?? null;
          b.quality = Math.max(b.quality, 1); // forward-filled -> uncertain
        }
      }
      return this.emit(k, b);
    });
  }

  /** Forget a machine's partial rows and last-known values (removed or reconfigured). */
  clear(machineId: number): void {
    for (const [k, b] of this.buckets) if (b.machineId === machineId) this.buckets.delete(k);
    this.lastKnown.delete(machineId);
  }

  pending(): number {
    return this.buckets.size;
  }

  private emit(k: string, b: Bucket): MergedRow {
    this.buckets.delete(k);
    const known = this.lastKnown.get(b.machineId) ?? {};
    const values: Record<string, number | null> = {};
    for (const s of this.keysFor(b.machineId)) {
      values[s] = b.values[s] ?? null;
      if (values[s] != null) known[s] = values[s];
    }
    this.lastKnown.set(b.machineId, known);
    return { machineId: b.machineId, sec: b.sec, values, quality: b.quality };
  }
}
