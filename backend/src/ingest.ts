/**
 * Buffers merged readings and writes them with one bulk INSERT every
 * `flushMs` instead of one INSERT per value. If the DB is down the batch
 * goes back on the buffer (capped) and is retried on the next flush.
 */
import { insertReadings } from './readings';
import type { LiveReading } from './types';

const MAX_BUFFER = 50_000; // ~4.6 h of 1 Hz data for 3 machines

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
      for (let i = 0; i < batch.length; i += 2000) await insertReadings(batch.slice(i, i + 2000));
      this.written += batch.length;
      if (Date.now() - this.lastLog > 60_000) {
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
