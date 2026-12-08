import type { Router } from 'express';
import type { Machine } from '../models';
import { readingBuckets } from '../readings';
import { BUCKETS, healthBuckets, healthRange, historyRange, latestHealth } from '../scoring/store';
import { HttpError, parseLimit, parseRange, wrap } from './util';

/** Validate ?bucket=; undefined when absent, HttpError(400) when not one of BUCKETS. */
export function parseBucket(v: unknown): string | undefined {
  if (v == null || v === '') return undefined;
  if (typeof v !== 'string' || !(v in BUCKETS)) {
    throw new HttpError(400, `bucket must be one of ${Object.keys(BUCKETS).join(', ')}`);
  }
  return v;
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

  // 10-minute health history (migration 010): long-range chart and the data behind real-speed RUL.
  // Default range: the last 30 days. Each point: { ts (bucket start), healthPct (mean), healthMin, n (scores) }.
  router.get(
    '/:id/health/history',
    wrap(async (req, res) => {
      const machine: Machine = res.locals.machine;
      const { from, to } = parseRange(req.query, 30 * 24 * 3600_000);
      const limit = parseLimit(req.query.limit);
      const history = await historyRange(machine.id, from, to, limit);
      res.json({ from: from.toISOString(), to: to.toISOString(), bucketS: 600, count: history.length, history });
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
export async function bucketedReadings(machineId: number, keys: string[], q: Record<string, unknown>) {
  const bucket = parseBucket(q.bucket);
  if (!bucket) return null;
  const { from, to } = parseRange(q);
  const limit = parseLimit(q.limit);
  const readings = await readingBuckets(machineId, keys, from, to, bucket, limit);
  return { from: from.toISOString(), to: to.toISOString(), bucket, count: readings.length, readings };
}
