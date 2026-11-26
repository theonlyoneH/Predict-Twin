import type { Router } from 'express';
import { QueryTypes } from 'sequelize';
import { sequelize, type Machine } from '../models';
import { BUCKETS, healthBuckets, healthRange, latestHealth } from '../scoring/store';
import type { LiveReading } from '../types';
import { HttpError, parseLimit, parseRange, wrap } from './util';

/** Validate ?bucket=; undefined when absent, HttpError(400) when not one of BUCKETS. */
export function parseBucket(v: unknown): string | undefined {
  if (v == null || v === '') return undefined;
  if (typeof v !== 'string' || !(v in BUCKETS)) {
    throw new HttpError(400, `bucket must be one of ${Object.keys(BUCKETS).join(', ')}`);
  }
  return v;
}

async function readingBuckets(machineId: number, from: Date, to: Date, bucket: string, limit: number): Promise<LiveReading[]> {
  const rows = await sequelize.query<{
    ts: Date;
    temperature: number | null;
    vibration: number | null;
    current: number | null;
    rpm: number | null;
    quality: number;
    sim_wear: number | null;
  }>(
    `SELECT * FROM (
       SELECT date_bin(CAST(:bucket AS interval), ts, TIMESTAMPTZ '2000-01-01') AS ts,
              avg(temperature) AS temperature, avg(vibration) AS vibration, avg("current") AS "current",
              avg(rpm) AS rpm, max(quality) AS quality, avg(sim_wear) AS sim_wear
       FROM sensor_readings
       WHERE machine_id = :id AND ts BETWEEN :from AND :to
       GROUP BY 1 ORDER BY 1 DESC LIMIT :limit
     ) x ORDER BY ts ASC`,
    { replacements: { id: machineId, from, to, limit, bucket: BUCKETS[bucket] }, type: QueryTypes.SELECT },
  );
  const n = (v: unknown) => (v == null ? null : Number(v));
  return rows.map((r) => ({
    machineId,
    ts: new Date(r.ts).toISOString(),
    temperature: n(r.temperature),
    vibration: n(r.vibration),
    current: n(r.current),
    rpm: n(r.rpm),
    quality: Number(r.quality),
    simMode: null,
    simWear: n(r.sim_wear),
  }));
}

/** Health routes, mounted on the machines router (/:id is already validated there). */
export function extendWithHealth(router: Router): void {
  router.get(
    '/:id/health/latest',
    wrap(async (_req, res) => {
      const machine: Machine = res.locals.machine;
      const row = (await latestHealth([machine.id])).get(machine.id);
      if (!row) return res.status(404).json({ error: 'no health scores yet' });
      res.json(row);
    }),
  );

  router.get(
    '/:id/health',
    wrap(async (req, res) => {
      const machine: Machine = res.locals.machine;
      const { from, to } = parseRange(req.query);
      const bucket = parseBucket(req.query.bucket);
      const limit = parseLimit(req.query.limit);
      const health = bucket
        ? await healthBuckets(machine.id, from, to, bucket, limit)
        : await healthRange(machine.id, from, to, limit);
      res.json({ from: from.toISOString(), to: to.toISOString(), bucket: bucket ?? null, count: health.length, health });
    }),
  );
}

/** ?bucket= support for GET /:id/readings; returns null when no bucket was asked for. */
export async function bucketedReadings(machineId: number, q: Record<string, unknown>) {
  const bucket = parseBucket(q.bucket);
  if (!bucket) return null;
  const { from, to } = parseRange(q);
  const limit = parseLimit(q.limit);
  const readings = await readingBuckets(machineId, from, to, bucket, limit);
  return { from: from.toISOString(), to: to.toISOString(), bucket, count: readings.length, readings };
}
