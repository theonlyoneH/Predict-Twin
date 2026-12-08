/** health_scores persistence (raw SQL: JSONB, ON CONFLICT and date_bin are simpler without the ORM). */
import { QueryTypes } from 'sequelize';
import { sequelize } from '../models';
import type { HealthResult } from '../types';
import type { HistoryBucket, HistoryDelta } from './history';

export const BUCKETS: Record<string, string> = {
  '1s': '1 second',
  '5s': '5 seconds',
  '10s': '10 seconds',
  '30s': '30 seconds',
  '1m': '1 minute',
  '5m': '5 minutes',
  '15m': '15 minutes',
};

interface HealthRow {
  machine_id: number;
  ts: Date;
  anomaly_score: number | null;
  if_health: number | null;
  early_warning: boolean | null;
  md_score: number | null;
  health_pct: number | null;
  failure_risk: number | null;
  contributions: Record<string, number> | null;
  deviation_sigma: Record<string, number> | null;
  ttf_real_s: number | null;
  rul_low_s: number | null;
  rul_high_s: number | null;
  rul_source: 'history' | 'window' | null;
  model_version: string | null;
}

const COLS = `machine_id, ts, anomaly_score, if_health, early_warning, md_score, health_pct, failure_risk,
              contributions, deviation_sigma, ttf_real_s, rul_low_s, rul_high_s, rul_source, model_version`;

export function rowToHealth(r: HealthRow): HealthResult {
  return {
    machineId: r.machine_id,
    ts: new Date(r.ts).toISOString(),
    anomalyScore: r.anomaly_score,
    ifHealth: r.if_health,
    earlyWarning: r.early_warning,
    mdScore: r.md_score,
    healthPct: r.health_pct,
    failureRisk: r.failure_risk,
    contributions: r.contributions,
    deviationSigma: r.deviation_sigma,
    ttfRealS: r.ttf_real_s,
    rulLowS: r.rul_low_s,
    rulHighS: r.rul_high_s,
    rulSource: r.rul_source ?? null,
    modelVersion: r.model_version,
  };
}

export async function insertHealth(rows: HealthResult[]): Promise<void> {
  if (!rows.length) return;
  const bind: unknown[] = [];
  const tuples = rows.map((r) => {
    const vals = [
      r.machineId,
      r.ts,
      r.anomalyScore,
      r.ifHealth,
      r.earlyWarning,
      r.mdScore,
      r.healthPct,
      r.failureRisk,
      r.contributions ? JSON.stringify(r.contributions) : null,
      r.deviationSigma ? JSON.stringify(r.deviationSigma) : null,
      r.ttfRealS,
      r.rulLowS ?? null,
      r.rulHighS ?? null,
      r.rulSource ?? null,
      r.modelVersion,
    ];
    const start = bind.length;
    bind.push(...vals);
    return `(${vals.map((_, i) => `$${start + i + 1}${i === 8 || i === 9 ? '::jsonb' : ''}`).join(', ')})`;
  });
  await sequelize.query(
    `INSERT INTO health_scores (${COLS}) VALUES ${tuples.join(', ')} ON CONFLICT (machine_id, ts) DO NOTHING`,
    { bind },
  );
}

export async function latestHealth(machineIds: number[]): Promise<Map<number, HealthResult>> {
  if (!machineIds.length) return new Map();
  const rows = await sequelize.query<HealthRow>(
    `SELECT h.* FROM unnest(ARRAY[:ids]::int[]) AS m(id)
     CROSS JOIN LATERAL (SELECT ${COLS} FROM health_scores WHERE machine_id = m.id ORDER BY ts DESC LIMIT 1) h`,
    { replacements: { ids: machineIds }, type: QueryTypes.SELECT },
  );
  return new Map(rows.map((r) => [r.machine_id, rowToHealth(r)]));
}

/** Newest `limit` raw rows in [from, to], returned oldest first. */
export async function healthRange(machineId: number, from: Date, to: Date, limit: number): Promise<HealthResult[]> {
  const rows = await sequelize.query<HealthRow>(
    `SELECT * FROM (
       SELECT ${COLS} FROM health_scores
       WHERE machine_id = :id AND ts BETWEEN :from AND :to ORDER BY ts DESC LIMIT :limit
     ) x ORDER BY ts ASC`,
    { replacements: { id: machineId, from, to, limit }, type: QueryTypes.SELECT },
  );
  return rows.map(rowToHealth);
}

export interface HealthBucket {
  ts: string;
  healthPct: number | null;
  healthMin: number | null;
  failureRisk: number | null;
  earlyWarning: boolean | null;
  ifHealth: number | null;
}

export async function healthBuckets(machineId: number, from: Date, to: Date, bucket: string, limit: number): Promise<HealthBucket[]> {
  const rows = await sequelize.query<{
    ts: Date;
    health_pct: number | null;
    health_min: number | null;
    failure_risk: number | null;
    early_warning: boolean | null;
    if_health: number | null;
  }>(
    `SELECT * FROM (
       SELECT date_bin(CAST(:bucket AS interval), ts, TIMESTAMPTZ '2000-01-01') AS ts,
              avg(health_pct) AS health_pct, min(health_pct) AS health_min,
              max(failure_risk) AS failure_risk, bool_or(early_warning) AS early_warning,
              avg(if_health) AS if_health
       FROM health_scores
       WHERE machine_id = :id AND ts BETWEEN :from AND :to
       GROUP BY 1 ORDER BY 1 DESC LIMIT :limit
     ) x ORDER BY ts ASC`,
    { replacements: { id: machineId, from, to, limit, bucket: BUCKETS[bucket] }, type: QueryTypes.SELECT },
  );
  return rows.map((r) => ({
    ts: new Date(r.ts).toISOString(),
    healthPct: r.health_pct == null ? null : Number(r.health_pct),
    healthMin: r.health_min == null ? null : Number(r.health_min),
    failureRisk: r.failure_risk == null ? null : Number(r.failure_risk),
    earlyWarning: r.early_warning,
    ifHealth: r.if_health == null ? null : Number(r.if_health),
  }));
}

// ---- downsampled health history (migration 010) -------------------------------------------------

/** Add bucket deltas (from HealthHistory.add) to health_history. */
export async function upsertHistory(deltas: HistoryDelta[]): Promise<void> {
  if (!deltas.length) return;
  const bind: unknown[] = [];
  const tuples = deltas.map((d) => {
    const start = bind.length;
    bind.push(d.machineId, new Date(d.ts).toISOString(), d.sum, d.min, d.n);
    return `($${start + 1}, $${start + 2}, $${start + 3}, $${start + 4}, $${start + 5})`;
  });
  await sequelize.query(
    `INSERT INTO health_history (machine_id, ts, health_sum, health_min, n) VALUES ${tuples.join(', ')}
     ON CONFLICT (machine_id, ts) DO UPDATE SET
       health_sum = health_history.health_sum + EXCLUDED.health_sum,
       health_min = LEAST(health_history.health_min, EXCLUDED.health_min),
       n = health_history.n + EXCLUDED.n`,
    { bind },
  );
}

interface HistoryRow {
  ts: Date;
  health_sum: number;
  health_min: number;
  n: number;
}

/** Newest `limit` buckets with ts >= since (bucket start), oldest first. */
export async function historySince(machineId: number, since: Date, limit: number): Promise<HistoryBucket[]> {
  const rows = await sequelize.query<HistoryRow>(
    `SELECT * FROM (
       SELECT ts, health_sum, health_min, n FROM health_history
       WHERE machine_id = :id AND ts >= :since ORDER BY ts DESC LIMIT :limit
     ) x ORDER BY ts ASC`,
    { replacements: { id: machineId, since, limit }, type: QueryTypes.SELECT },
  );
  return rows.map((r) => ({ ts: new Date(r.ts).getTime(), sum: Number(r.health_sum), min: Number(r.health_min), n: Number(r.n) }));
}

export interface HistoryOut {
  ts: string;
  healthPct: number;
  healthMin: number;
  n: number;
}

/** Buckets in [from, to] for the API (newest `limit`, oldest first). */
export async function historyRange(machineId: number, from: Date, to: Date, limit: number): Promise<HistoryOut[]> {
  const rows = await sequelize.query<HistoryRow>(
    `SELECT * FROM (
       SELECT ts, health_sum, health_min, n FROM health_history
       WHERE machine_id = :id AND ts BETWEEN :from AND :to ORDER BY ts DESC LIMIT :limit
     ) x ORDER BY ts ASC`,
    { replacements: { id: machineId, from, to, limit }, type: QueryTypes.SELECT },
  );
  return rows.map((r) => ({
    ts: new Date(r.ts).toISOString(),
    healthPct: Number(r.health_sum) / Number(r.n),
    healthMin: Number(r.health_min),
    n: Number(r.n),
  }));
}
