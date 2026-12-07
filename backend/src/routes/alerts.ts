import { Router } from 'express';
import { AlertAlreadyResolved, AlertNotFound, type AlertService } from '../alerts/service';
import type { Machine } from '../models';
import type { AlertStatus } from '../types';
import { HttpError, parseDate, parseRange, wrap } from './util';

const STATUSES: AlertStatus[] = ['active', 'acknowledged', 'resolved'];

function parseId(raw: string): number {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'invalid alert id');
  return id;
}

async function mapErrors<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof AlertNotFound) throw new HttpError(404, e.message);
    if (e instanceof AlertAlreadyResolved) throw new HttpError(409, e.message);
    throw e;
  }
}

/** /api/alerts */
export function alertsRouter(service: AlertService): Router {
  const router = Router();

  /** GET /api/alerts?status=active,acknowledged&machineId=&limit= */
  router.get(
    '/',
    wrap(async (req, res) => {
      const statuses = String(req.query.status ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const bad = statuses.filter((s) => !STATUSES.includes(s as AlertStatus));
      if (bad.length) throw new HttpError(400, `status must be a comma list of ${STATUSES.join(', ')}`);
      const machineId = req.query.machineId ? Number(req.query.machineId) : undefined;
      if (machineId !== undefined && (!Number.isInteger(machineId) || machineId <= 0)) throw new HttpError(400, 'invalid machineId');
      const limit = Math.min(Math.max(Number(req.query.limit) || 200, 1), 1000);
      if (req.query.from && !parseDate(req.query.from)) throw new HttpError(400, '`from` is not a valid ISO timestamp');
      const from = parseDate(req.query.from);
      res.json(await service.list({ statuses: statuses as AlertStatus[], machineId, limit, from }));
    }),
  );

  router.post(
    '/:id/ack',
    wrap(async (req, res) => {
      const user = res.locals.user as { name: string } | undefined;
      const by = user && user.name !== 'anonymous' ? user.name : typeof req.body?.by === 'string' && req.body.by.trim() ? req.body.by.trim().slice(0, 80) : 'operator';
      res.json(await mapErrors(service.acknowledge(parseId(req.params.id), by)));
    }),
  );

  router.post(
    '/:id/resolve',
    wrap(async (req, res) => {
      res.json(await mapErrors(service.resolve(parseId(req.params.id))));
    }),
  );

  return router;
}

/** GET /api/machines/:id/alerts?from&to (chart markers), mounted on the machines router. */
export function extendWithAlerts(service: AlertService) {
  return (router: Router) => {
    router.get(
      '/:id/alerts',
      wrap(async (req, res) => {
        const machine: Machine = res.locals.machine;
        const { from, to } = parseRange(req.query, 60 * 60 * 1000);
        res.json(await service.forMachine(machine.id, from, to));
      }),
    );
  };
}
