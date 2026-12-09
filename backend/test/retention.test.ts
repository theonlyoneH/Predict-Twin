import { describe, expect, it } from 'vitest';
import { requiredRole } from '../src/auth';
import { Retention, RetentionBusyError, RetentionOffError, retentionSettingsFromEnv, type Sql } from '../src/retention';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-09T12:00:00Z');

/** A tiny in-memory stand-in for the SQL the retention job sends. */
function fakeDb(rows: Record<string, { machine_id: number; ts: Date }[]>, machines = [1, 2]) {
  const log: string[] = [];
  const runs: Record<string, unknown>[] = [];
  let lockHeld = false;
  const sql: Sql = async <T,>(text: string, p: unknown[] = []) => {
    log.push(text.replace(/\s+/g, ' ').trim());
    if (/pg_try_advisory_lock/.test(text)) {
      const locked = !lockHeld;
      lockHeld = true;
      return [{ locked }] as T[];
    }
    if (/pg_advisory_unlock/.test(text)) {
      lockHeld = false;
      return [] as T[];
    }
    if (/^SELECT id FROM machines/.test(text)) return machines.map((id) => ({ id })) as T[];
    if (/INSERT INTO retention_runs/.test(text)) {
      runs.push({ id: runs.length + 1, started_at: new Date(NOW), trigger: p[0], raw_cutoff: p[1], history_cutoff: p[2], requested_by: p[3] });
      return [{ id: String(runs.length) }] as T[];
    }
    if (/UPDATE retention_runs/.test(text)) {
      const r = runs[Number(p[0]) - 1];
      Object.assign(r, { finished_at: new Date(NOW), deleted: JSON.parse(String(p[1])), error: p[2] });
      return [r] as T[];
    }
    if (/^ANALYZE/.test(text)) return [] as T[];
    const del = /DELETE FROM (\w+)/.exec(text);
    if (del) {
      const [m, cutoff, limit] = p as [number, Date, number];
      const table = rows[del[1]];
      const old = table.filter((r) => r.machine_id === m && r.ts < cutoff).slice(0, limit);
      rows[del[1]] = table.filter((r) => !old.includes(r));
      return old.map(() => ({})) as T[];
    }
    throw new Error(`unexpected SQL: ${text}`);
  };
  return { sql, log, runs, rows, holdLock: () => (lockHeld = true) };
}

const series = (machine_id: number, days: number[]) => days.map((d) => ({ machine_id, ts: new Date(NOW - d * DAY) }));

describe('retentionSettingsFromEnv', () => {
  it('is off by default', () => {
    const s = retentionSettingsFromEnv({});
    expect(s).toMatchObject({ rawDays: 0, historyDays: 0, intervalMs: 3_600_000, batchSize: 5000 });
    expect(new Retention(async () => [], s).enabled).toBe(false);
  });

  it('keeps at least a day of raw data and never less history than raw data', () => {
    expect(retentionSettingsFromEnv({ RETENTION_RAW_DAYS: '0.1' }).rawDays).toBe(1);
    expect(retentionSettingsFromEnv({ RETENTION_RAW_DAYS: '14', RETENTION_HISTORY_DAYS: '7' }).historyDays).toBe(14);
    expect(retentionSettingsFromEnv({ RETENTION_RAW_DAYS: '-3', RETENTION_BATCH: '5' })).toMatchObject({ rawDays: 0, batchSize: 5000 });
  });
});

describe('Retention.run', () => {
  const settings = { rawDays: 7, historyDays: 30, intervalMs: 0, batchSize: 2 };

  it('deletes only rows past each cutoff, per machine, in batches', async () => {
    const db = fakeDb({
      readings: [...series(1, [1, 8, 9, 10, 40]), ...series(2, [2, 8])],
      health_scores: series(1, [3, 8]),
      health_history: [...series(1, [8, 31, 60]), ...series(2, [29])],
    });
    const run = await new Retention(db.sql, settings, undefined, () => NOW).run('manual', 'admin');
    expect(run.deleted).toEqual({ readings: 5, health_scores: 1, health_history: 2 });
    expect(run).toMatchObject({ trigger: 'manual', requestedBy: 'admin', error: null });
    expect(run.rawCutoff).toBe(new Date(NOW - 7 * DAY).toISOString());
    expect(db.rows.readings.map((r) => r.ts.getTime())).toEqual([NOW - DAY, NOW - 2 * DAY]);
    expect(db.rows.health_history).toHaveLength(2);
    // machine 1 readings: 4 old rows in batches of 2 -> 2, 2, 0
    expect(db.log.filter((s) => s.includes('DELETE FROM readings')).length).toBe(4);
    expect(db.log.at(-1)).toMatch(/pg_advisory_unlock/);
  });

  it('keeps a table whose setting is 0', async () => {
    const db = fakeDb({ readings: series(1, [100]), health_scores: series(1, [100]), health_history: series(1, [100]) });
    const run = await new Retention(db.sql, { ...settings, historyDays: 0 }, undefined, () => NOW).run('schedule');
    expect(run.deleted).toEqual({ readings: 1, health_scores: 1 });
    expect(db.rows.health_history).toHaveLength(1);
    expect(run.historyCutoff).toBeNull();
  });

  it('refuses when off, or when another backend holds the lock', async () => {
    const off = fakeDb({});
    await expect(new Retention(off.sql, { ...settings, rawDays: 0, historyDays: 0 }).run('manual')).rejects.toThrow(RetentionOffError);
    const busy = fakeDb({ readings: [], health_scores: [], health_history: [] });
    busy.holdLock();
    await expect(new Retention(busy.sql, settings).run('manual')).rejects.toThrow(RetentionBusyError);
    expect(busy.runs).toHaveLength(0);
  });

  it('records a failed run with its error instead of throwing', async () => {
    const db = fakeDb({ health_scores: [], health_history: [] } as never);
    const run = await new Retention(db.sql, settings, undefined, () => NOW).run('manual');
    expect(run.error).toBeTruthy();
    expect(run.finishedAt).not.toBeNull();
  });
});

describe('auth', () => {
  it('makes /system admin-only, reads included', () => {
    expect(requiredRole('GET', '/system/storage')).toBe('admin');
    expect(requiredRole('POST', '/system/retention/run')).toBe('admin');
  });
});
