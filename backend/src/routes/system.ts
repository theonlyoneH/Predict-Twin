/** /api/system: storage and data retention (admin only; the auth guard enforces it). */
import express, { type Router } from 'express';
import { Retention, RetentionBusyError, RetentionOffError } from '../retention';
import { wrap } from './util';

export function systemRouter(retention: Retention): Router {
  const r = express.Router();
  r.get('/storage', wrap(async (_req, res) => res.json(await retention.storage())));
  r.post(
    '/retention/run',
    wrap(async (_req, res) => {
      try {
        res.json(await retention.run('manual', (res.locals.user as { name?: string } | undefined)?.name ?? null));
      } catch (err) {
        if (err instanceof RetentionOffError || err instanceof RetentionBusyError) res.status(409).json({ error: err.message });
        else throw err;
      }
    }),
  );
  return r;
}
