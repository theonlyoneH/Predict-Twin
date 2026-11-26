/**
 * Pure merger (no I/O): turns individual OPC UA sensor updates into one row
 * per (machine, second of source timestamp).
 *
 * - A row is emitted as soon as all four sensors for that machine/second arrived.
 * - A row still incomplete after `timeoutMs` is emitted with the missing
 *   sensors forward-filled from that machine's last known value, and its
 *   quality raised to at least 1 (uncertain).
 * - quality = worst OPC UA severity seen in the row: 0 good, 1 uncertain, 2 bad.
 */
export const SENSORS = ['temperature', 'vibration', 'current', 'rpm'] as const;
export type Sensor = (typeof SENSORS)[number];

export interface MergedRow {
  machineId: number;
  /** Unix seconds of the source timestamp. */
  sec: number;
  values: Record<Sensor, number | null>;
  quality: number;
}

interface Bucket {
  machineId: number;
  sec: number;
  values: Partial<Record<Sensor, number | null>>;
  quality: number;
  firstSeen: number;
}

export const DEFAULT_BUCKET_TIMEOUT_MS = 2500;

export class Merger {
  private buckets = new Map<string, Bucket>();
  private lastKnown = new Map<number, Partial<Record<Sensor, number | null>>>();

  constructor(private readonly timeoutMs = DEFAULT_BUCKET_TIMEOUT_MS) {}

  /** Add one sensor value. Returns the row it completed, if any. */
  push(machineId: number, sensor: Sensor, value: unknown, severity: number, ts: Date, nowMs = Date.now()): MergedRow | null {
    const sec = Math.floor(ts.getTime() / 1000);
    const key = `${machineId}:${sec}`;
    let b = this.buckets.get(key);
    if (!b) {
      b = { machineId, sec, values: {}, quality: 0, firstSeen: nowMs };
      this.buckets.set(key, b);
    }
    b.values[sensor] = typeof value === 'number' && Number.isFinite(value) ? value : null;
    b.quality = Math.max(b.quality, severity);
    return SENSORS.every((s) => s in b!.values) ? this.emit(key, b) : null;
  }

  /** Emit every bucket older than the timeout, oldest first, forward-filling gaps. */
  flushStale(nowMs = Date.now()): MergedRow[] {
    const stale = [...this.buckets.entries()]
      .filter(([, b]) => nowMs - b.firstSeen > this.timeoutMs)
      .sort(([, a], [, b]) => a.sec - b.sec || a.machineId - b.machineId);
    return stale.map(([key, b]) => {
      const known = this.lastKnown.get(b.machineId) ?? {};
      for (const s of SENSORS) {
        if (!(s in b.values)) {
          b.values[s] = known[s] ?? null;
          b.quality = Math.max(b.quality, 1); // forward-filled -> uncertain
        }
      }
      return this.emit(key, b);
    });
  }

  /** Forget a machine's partial rows and last-known values (e.g. it was removed). */
  clear(machineId: number): void {
    for (const [key, b] of this.buckets) if (b.machineId === machineId) this.buckets.delete(key);
    this.lastKnown.delete(machineId);
  }

  pending(): number {
    return this.buckets.size;
  }

  private emit(key: string, b: Bucket): MergedRow {
    this.buckets.delete(key);
    const known = this.lastKnown.get(b.machineId) ?? {};
    for (const s of SENSORS) if (b.values[s] != null) known[s] = b.values[s];
    this.lastKnown.set(b.machineId, known);
    return {
      machineId: b.machineId,
      sec: b.sec,
      values: {
        temperature: b.values.temperature ?? null,
        vibration: b.values.vibration ?? null,
        current: b.values.current ?? null,
        rpm: b.values.rpm ?? null,
      },
      quality: b.quality,
    };
  }
}
