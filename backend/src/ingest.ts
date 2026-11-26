/**
 * Buffers merged readings and writes them with one bulk INSERT every
 * `flushMs` instead of one INSERT per value. If the DB is down the batch
 * goes back on the buffer (capped) and is retried on the next flush.
 */
import { SensorReading } from './models';
import type { LiveReading } from './types';

const MAX_BUFFER = 20_000; // ~5.5h of 1 Hz data

export class Ingestor {
  private buffer: LiveReading[] = [];
  private timer: NodeJS.Timeout | null = null;
  private flushing = false;
  private written = 0;
  private lastLog = Date.now();

  constructor(private readonly flushMs: number) {}

  start(): void {
    this.timer = setInterval(() => void this.flush(), this.flushMs);
  }

  push(r: LiveReading): void {
    this.buffer.push(r);
    if (this.buffer.length > MAX_BUFFER) {
      const dropped = this.buffer.length - MAX_BUFFER;
      this.buffer.splice(0, dropped);
      console.warn(`[ingest] buffer full, dropped ${dropped} oldest rows`);
    }
  }

  async flush(): Promise<void> {
    if (this.flushing || this.buffer.length === 0) return;
    this.flushing = true;
    const batch = this.buffer.splice(0, this.buffer.length);
    try {
      await SensorReading.bulkCreate(
        batch.map((r) => ({
          machineId: r.machineId,
          ts: new Date(r.ts),
          temperature: r.temperature,
          vibration: r.vibration,
          current: r.current,
          rpm: r.rpm,
          quality: r.quality,
          simMode: r.simMode,
          simWear: r.simWear,
        })),
        { validate: false, returning: false },
      );
      this.written += batch.length;
      if (Date.now() - this.lastLog > 30_000) {
        console.log(`[ingest] ${this.written} rows written so far`);
        this.lastLog = Date.now();
      }
    } catch (err) {
      console.error(`[ingest] bulk insert of ${batch.length} rows failed, will retry:`, (err as Error).message);
      this.buffer.unshift(...batch);
    } finally {
      this.flushing = false;
    }
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }
}
