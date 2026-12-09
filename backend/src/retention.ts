/**
 * Data retention (v1.2, migration 012).
 *
 * The per-second tables grow by about 500 MB per hour at 200 machines (scripts/loadtest-results.md). This job
 * deletes `readings` and `health_scores` older than RETENTION_RAW_DAYS and `health_history` (10-minute buckets,
 * used by real-speed RUL and the long-term chart) older than RETENTION_HISTORY_DAYS. Alerts, machine events,
 * machines and users are never touched.
 *
 * Both settings default to 0 = keep everything, so an existing database is never thinned without someone asking
 * for it. Deletes run per machine in batches (on the (machine_id, ts) indexes) so the ingest never waits on one
 * big lock; a Postgres advisory lock keeps two backends from running it at once. Space is returned to Postgres
 * for reuse by autovacuum; the file on disk does not shrink (that would need VACUUM FULL, which locks the table).
 */

export interface RetentionSettings {
  /** Days of per-second readings and health scores to keep; 0 = keep everything. */
  rawDays: number;
  /** Days of 10-minute health history to keep; 0 = keep everything. */
  historyDays: number;
  /** How often the scheduled run happens (ms); 0 = only on request. */
  intervalMs: number;
  /** Rows per DELETE statement. */
  batchSize: number;
}

/** Parameterised SQL ($1, $2, ...) returning rows. */
export type Sql = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;

/** One database connection for a whole run (the advisory lock belongs to a connection, not to a pool). */
export interface SqlSession {
  sql: Sql;
  close(): Promise<void>;
}

export type RetentionTable = 'readings' | 'health_scores' | 'health_history';
export const RETENTION_TABLES: RetentionTable[] = ['readings', 'health_scores', 'health_history'];
/** Tables shown on the storage page (the retained ones first). */
export const STORAGE_TABLES = [...RETENTION_TABLES, 'alerts', 'machine_events'] as const;

export interface RetentionRun {
  id: number;
  startedAt: string;
  finishedAt: string | null;
  trigger: 'schedule' | 'manual';
  rawCutoff: string | null;
  historyCutoff: string | null;
  deleted: Partial<Record<RetentionTable, number>>;
  error: string | null;
  requestedBy: string | null;
}

export interface TableStorage {
  table: string;
  bytes: number;
  /** Postgres' estimate (fast; exact counts take seconds on big tables). */
  rowsEstimate: number;
  oldest: string | null;
  newest: string | null;
  /** Days this table is kept: null = not managed by retention, 0 = kept forever. */
  keepDays: number | null;
}

export interface StorageReport {
  databaseBytes: number;
  tables: TableStorage[];
  retention: RetentionSettings & { enabled: boolean; running: boolean; nextRunAt: string | null };
  lastRun: RetentionRun | null;
}

const DAY_MS = 86_400_000;
const LOCK_KEY = 727275;
const TS_COL: Record<string, string> = {
  readings: 'ts',
  health_scores: 'ts',
  health_history: 'ts',
  alerts: 'raised_at',
  machine_events: 'ts',
};

const num = (v: string | undefined, d: number, min = 0) => {
  const n = v != null && v !== '' ? Number(v) : NaN;
  return Number.isFinite(n) && n >= min ? n : d;
};

export function retentionSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): RetentionSettings {
  const rawDays = num(env.RETENTION_RAW_DAYS, 0);
  const historyDays = num(env.RETENTION_HISTORY_DAYS, 0);
  return {
    // never fewer than 1 day of raw data: scoring, training baselines and the charts read the recent rows
    rawDays: rawDays > 0 ? Math.max(1, rawDays) : 0,
    // the history must outlive the raw data it summarises
    historyDays: historyDays > 0 ? Math.max(historyDays, rawDays, 1) : 0,
    intervalMs: num(env.RETENTION_INTERVAL_MIN, 60) * 60_000,
    batchSize: Math.round(num(env.RETENTION_BATCH, 5000, 100)),
  };
}

export class RetentionBusyError extends Error {
  constructor() {
    super('a cleanup is already running');
  }
}

export class RetentionOffError extends Error {
  constructor() {
    super('retention is off: set RETENTION_RAW_DAYS and / or RETENTION_HISTORY_DAYS for the backend');
  }
}

interface RunRow {
  id: string | number;
  started_at: Date | string;
  finished_at: Date | string | null;
  trigger: 'schedule' | 'manual';
  raw_cutoff: Date | string | null;
  history_cutoff: Date | string | null;
  deleted: Record<string, number> | string | null;
  error: string | null;
  requested_by: string | null;
}

const iso = (d: Date | string | null | undefined) => (d == null ? null : new Date(d).toISOString());

function toRun(r: RunRow): RetentionRun {
  return {
    id: Number(r.id),
    startedAt: iso(r.started_at)!,
    finishedAt: iso(r.finished_at),
    trigger: r.trigger,
    rawCutoff: iso(r.raw_cutoff),
    historyCutoff: iso(r.history_cutoff),
    deleted: (typeof r.deleted === 'string' ? JSON.parse(r.deleted) : r.deleted) ?? {},
    error: r.error,
    requestedBy: r.requested_by,
  };
}

export class Retention {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private nextRunAt: number | null = null;

  constructor(
    private readonly sql: Sql,
    readonly settings: RetentionSettings,
    private readonly openSession: () => Promise<SqlSession> = async () => ({ sql, close: async () => undefined }),
    private readonly now: () => number = Date.now,
  ) {}

  get enabled(): boolean {
    return this.settings.rawDays > 0 || this.settings.historyDays > 0;
  }

  /** Cutoffs for a run at `now`; null = keep that data. */
  cutoffs(now = this.now()): { raw: Date | null; history: Date | null } {
    const { rawDays, historyDays } = this.settings;
    return {
      raw: rawDays > 0 ? new Date(now - rawDays * DAY_MS) : null,
      history: historyDays > 0 ? new Date(now - historyDays * DAY_MS) : null,
    };
  }

  /** Scheduled runs: the first a minute after start, then every intervalMs. */
  start(firstDelayMs = 60_000): void {
    if (!this.enabled || this.settings.intervalMs <= 0 || this.timer) return;
    const schedule = (ms: number) => {
      this.nextRunAt = this.now() + ms;
      this.timer = setTimeout(async () => {
        await this.run('schedule').catch((err) => {
          if (!(err instanceof RetentionBusyError)) console.error('[retention]', (err as Error).message);
        });
        if (this.timer) schedule(this.settings.intervalMs);
      }, ms);
      this.timer.unref?.();
    };
    schedule(firstDelayMs);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.nextRunAt = null;
  }

  /** Delete old rows now. Throws RetentionOffError / RetentionBusyError. */
  async run(trigger: 'schedule' | 'manual', requestedBy: string | null = null): Promise<RetentionRun> {
    if (!this.enabled) throw new RetentionOffError();
    if (this.running) throw new RetentionBusyError();
    this.running = true;
    let session: SqlSession | null = null;
    try {
      session = await this.openSession();
      const { sql } = session;
      const [{ locked }] = await sql<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [LOCK_KEY]);
      if (!locked) throw new RetentionBusyError(); // another backend is cleaning up
      try {
        return await this.runLocked(sql, trigger, requestedBy);
      } finally {
        await sql('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => undefined);
      }
    } finally {
      this.running = false;
      await session?.close().catch(() => undefined);
    }
  }

  private async runLocked(sql: Sql, trigger: 'schedule' | 'manual', requestedBy: string | null): Promise<RetentionRun> {
    const { raw, history } = this.cutoffs();
    const [row] = await sql<{ id: string }>(
      'INSERT INTO retention_runs (trigger, raw_cutoff, history_cutoff, requested_by) VALUES ($1, $2, $3, $4) RETURNING id',
      [trigger, raw, history, requestedBy],
    );
    const id = Number(row.id);
    const deleted: Partial<Record<RetentionTable, number>> = {};
    let error: string | null = null;
    try {
      const machines = (await sql<{ id: number }>('SELECT id FROM machines ORDER BY id')).map((m) => Number(m.id));
      for (const table of RETENTION_TABLES) {
        const cutoff = table === 'health_history' ? history : raw;
        if (!cutoff) continue;
        deleted[table] = 0;
        for (const m of machines) deleted[table]! += await this.deleteOld(sql, table, m, cutoff);
        // refresh the row estimate the storage page shows
        if (deleted[table]) await sql(`ANALYZE ${table}`);
      }
    } catch (err) {
      error = (err as Error).message;
    }
    const [done] = await sql<RunRow>(
      'UPDATE retention_runs SET finished_at = now(), deleted = $2::jsonb, error = $3 WHERE id = $1 RETURNING *',
      [id, JSON.stringify(deleted), error],
    );
    const total = Object.values(deleted).reduce((a, b) => a + (b ?? 0), 0);
    console.log(`[retention] ${trigger} run: ${total} rows deleted (${JSON.stringify(deleted)})${error ? `, error: ${error}` : ''}`);
    return toRun(done);
  }

  /** Delete one machine's rows older than `cutoff` from `table`, batchSize rows per statement. */
  private async deleteOld(sql: Sql, table: RetentionTable, machineId: number, cutoff: Date): Promise<number> {
    // readings and health_history have the primary key (machine_id, ts); health_scores has an id
    const key = table === 'health_scores' ? 'id' : 'machine_id, ts';
    const stmt = `WITH old AS (SELECT ${key} FROM ${table} WHERE machine_id = $1 AND ts < $2 ORDER BY ts LIMIT $3)
                  DELETE FROM ${table} t USING old WHERE ${
                    table === 'health_scores' ? 't.id = old.id' : 't.machine_id = old.machine_id AND t.ts = old.ts'
                  } RETURNING 1`;
    let total = 0;
    for (;;) {
      const n = (await sql(stmt, [machineId, cutoff, this.settings.batchSize])).length;
      total += n;
      if (n < this.settings.batchSize) return total;
    }
  }

  async lastRun(): Promise<RetentionRun | null> {
    const [r] = await this.sql<RunRow>('SELECT * FROM retention_runs ORDER BY started_at DESC, id DESC LIMIT 1');
    return r ? toRun(r) : null;
  }

  async storage(): Promise<StorageReport> {
    const [{ bytes }] = await this.sql<{ bytes: string }>('SELECT pg_database_size(current_database()) AS bytes');
    const tables: TableStorage[] = [];
    for (const table of STORAGE_TABLES) {
      const col = TS_COL[table];
      const [size] = await this.sql<{ bytes: string | null; rows: string | null }>(
        `SELECT pg_total_relation_size(c.oid) AS bytes, greatest(c.reltuples, 0)::bigint AS rows
         FROM pg_class c WHERE c.oid = to_regclass($1)`,
        [table],
      );
      if (!size) continue; // table not there (older database)
      // per machine, so each min / max is one index lookup instead of a full scan
      const [range] = await this.sql<{ oldest: Date | null; newest: Date | null }>(
        `SELECT min(x.lo) AS oldest, max(x.hi) AS newest FROM machines m, LATERAL (
           SELECT (SELECT min(${col}) FROM ${table} WHERE machine_id = m.id) AS lo,
                  (SELECT max(${col}) FROM ${table} WHERE machine_id = m.id) AS hi) x`,
      );
      const keepDays =
        table === 'health_history' ? this.settings.historyDays : table === 'readings' || table === 'health_scores' ? this.settings.rawDays : null;
      tables.push({
        table,
        bytes: Number(size.bytes ?? 0),
        rowsEstimate: Number(size.rows ?? 0),
        oldest: iso(range?.oldest),
        newest: iso(range?.newest),
        keepDays,
      });
    }
    return {
      databaseBytes: Number(bytes),
      tables,
      retention: {
        ...this.settings,
        enabled: this.enabled,
        running: this.running,
        nextRunAt: this.nextRunAt ? new Date(this.nextRunAt).toISOString() : null,
      },
      lastRun: await this.lastRun(),
    };
  }
}
