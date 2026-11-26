/** Storage of merged readings in `readings` (values as JSONB, one row per machine per second). */
import { QueryTypes } from 'sequelize';
import { sequelize } from './models';
import { BUCKETS } from './scoring/store';
import type { LiveReading } from './types';

interface Row {
  machine_id: number;
  ts: Date;
  values: Record<string, number | null>;
  quality: number;
  sim_mode: string | null;
  sim_wear: number | null;
}

export function rowToLive(r: Row): LiveReading {
  const values = r.values ?? {};
  return {
    machineId: r.machine_id,
    ts: new Date(r.ts).toISOString(),
    values,
    ...values,
    quality: Number(r.quality),
    simMode: r.sim_mode,
    simWear: r.sim_wear == null ? null : Number(r.sim_wear),
  };
}

export async function insertReadings(rows: LiveReading[]): Promise<void> {
  if (!rows.length) return;
  const bind: unknown[] = [];
  const tuples = rows.map((r) => {
    const start = bind.length;
    bind.push(r.machineId, r.ts, JSON.stringify(r.values), r.quality, r.simMode, r.simWear);
    return `($${start + 1}, $${start + 2}, $${start + 3}::jsonb, $${start + 4}, $${start + 5}, $${start + 6})`;
  });
  await sequelize.query(
    `INSERT INTO readings (machine_id, ts, "values", quality, sim_mode, sim_wear) VALUES ${tuples.join(', ')}
     ON CONFLICT (machine_id, ts) DO NOTHING`,
    { bind },
  );
}

/** Newest `limit` rows in [from, to], oldest first. */
export async function readingsRange(machineId: number, from: Date, to: Date, limit: number): Promise<LiveReading[]> {
  const rows = await sequelize.query<Row>(
    `SELECT * FROM (SELECT * FROM readings WHERE machine_id = :m AND ts BETWEEN :from AND :to ORDER BY ts DESC LIMIT :limit) x ORDER BY ts`,
    { replacements: { m: machineId, from, to, limit }, type: QueryTypes.SELECT },
  );
  return rows.map(rowToLive);
}

const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;

/** Averages per bucket for the given sensor keys (keys are validated identifiers). */
export async function readingBuckets(machineId: number, keys: string[], from: Date, to: Date, bucket: string, limit: number): Promise<LiveReading[]> {
  const safe = keys.filter((k) => KEY_RE.test(k));
  const obj = safe.length ? `jsonb_build_object(${safe.map((k) => `'${k}', avg(("values"->>'${k}')::float8)`).join(', ')})` : `'{}'::jsonb`;
  const rows = await sequelize.query<Row>(
    `SELECT * FROM (
       SELECT :m AS machine_id, date_bin(CAST(:bucket AS interval), ts, TIMESTAMPTZ '2000-01-01') AS ts,
              ${obj} AS "values", max(quality) AS quality, NULL AS sim_mode, avg(sim_wear) AS sim_wear
       FROM readings WHERE machine_id = :m AND ts BETWEEN :from AND :to
       GROUP BY 2 ORDER BY 2 DESC LIMIT :limit
     ) x ORDER BY ts`,
    { replacements: { m: machineId, from, to, limit, bucket: BUCKETS[bucket] }, type: QueryTypes.SELECT },
  );
  return rows.map(rowToLive);
}

export async function latestReadings(ids: number[]): Promise<Map<number, LiveReading>> {
  if (!ids.length) return new Map();
  const rows = await sequelize.query<Row>(
    `SELECT r.* FROM unnest(ARRAY[:ids]::int[]) AS m(id)
     CROSS JOIN LATERAL (SELECT * FROM readings WHERE machine_id = m.id ORDER BY ts DESC LIMIT 1) r`,
    { replacements: { ids }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map((r) => [r.machine_id, rowToLive(r)]));
}

/** Good-quality rows since `since` (training data). */
export async function healthyRows(machineId: number, from: Date, to: Date, limit = 200_000): Promise<LiveReading[]> {
  const rows = await sequelize.query<Row>(
    `SELECT * FROM readings WHERE machine_id = :m AND quality = 0 AND ts BETWEEN :from AND :to ORDER BY ts LIMIT :limit`,
    { replacements: { m: machineId, from, to, limit }, type: QueryTypes.SELECT },
  );
  return rows.map(rowToLive);
}

/** Good rows collected since the last reset/creation (learning progress). */
export async function baselineCount(machineId: number, since: Date | null): Promise<number> {
  const [r] = await sequelize.query<{ n: string }>(
    `SELECT count(*) AS n FROM readings WHERE machine_id = :m AND quality = 0 AND (CAST(:since AS timestamptz) IS NULL OR ts > CAST(:since AS timestamptz))`,
    { replacements: { m: machineId, since }, type: QueryTypes.SELECT },
  );
  return Number(r?.n ?? 0);
}
