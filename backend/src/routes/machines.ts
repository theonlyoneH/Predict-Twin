import { Router, type NextFunction, type Request, type Response } from 'express';
import { Op } from 'sequelize';
import { Machine, SensorReading } from '../models';
import { OpcFleetClient, OpcUnavailableError } from '../opcClient';
import type { LiveReading } from '../types';

const MODES = ['normal', 'degrading', 'failed'];
const DEFAULT_WINDOW_MS = 10 * 60 * 1000;
export const MAX_LIMIT = 50_000;

export function toLive(r: SensorReading): LiveReading {
  return {
    machineId: r.machineId,
    ts: r.ts.toISOString(),
    temperature: r.temperature,
    vibration: r.vibration,
    current: r.current,
    rpm: r.rpm,
    quality: r.quality,
    simMode: r.simMode,
    simWear: r.simWear,
  };
}

export function parseDate(v: unknown): Date | null {
  if (typeof v !== 'string' || v === '') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Parse ?from&to (ISO) with a default window ending now. Throws HttpError(400) on bad input. */
export function parseRange(q: Record<string, unknown>, defaultWindowMs = DEFAULT_WINDOW_MS): { from: Date; to: Date } {
  if (q.from != null && q.from !== '' && !parseDate(q.from)) throw new HttpError(400, '`from` is not a valid ISO timestamp');
  if (q.to != null && q.to !== '' && !parseDate(q.to)) throw new HttpError(400, '`to` is not a valid ISO timestamp');
  const to = parseDate(q.to) ?? new Date();
  const from = parseDate(q.from) ?? new Date(to.getTime() - defaultWindowMs);
  if (from > to) throw new HttpError(400, '`from` must be before `to`');
  return { from, to };
}

export function parseLimit(v: unknown, d = 5000): number {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? Math.min(n, MAX_LIMIT) : d;
}

type Handler = (req: Request, res: Response) => Promise<unknown>;
export const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

/** Express param handler: validates :id, attaches res.locals.machine. */
export function machineParam(req: Request, res: Response, next: NextFunction, raw: string): void {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'invalid machine id' });
    return;
  }
  Machine.findByPk(id)
    .then((m) => {
      if (!m) return res.status(404).json({ error: `machine ${id} not found` });
      res.locals.machine = m;
      next();
    })
    .catch(next);
}

export interface MachineRouterHooks {
  /** Extra per-machine routes (health, alerts) mounted on the same router. */
  extend?: (router: Router) => void;
}

export function machinesRouter(fleet: OpcFleetClient, hooks: MachineRouterHooks = {}): Router {
  const router = Router();
  router.param('id', machineParam);

  router.get(
    '/',
    wrap(async (_req, res) => {
      const machines = await Machine.findAll({ order: [['id', 'ASC']] });
      res.json(machines.map((m) => ({ ...m.toJSON(), live: fleet.getStatus(m.id) })));
    }),
  );

  /** GET /machines/:id/readings?from=ISO&to=ISO&limit=N  (default: last 10 minutes, ascending) */
  router.get(
    '/:id/readings',
    wrap(async (req, res) => {
      const machine: Machine = res.locals.machine;
      const { from, to } = parseRange(req.query);
      const limit = parseLimit(req.query.limit);

      // Newest `limit` rows in the window, returned oldest-first for charting.
      const rows = await SensorReading.findAll({
        where: { machineId: machine.id, ts: { [Op.between]: [from, to] } },
        order: [['ts', 'DESC']],
        limit,
      });
      res.json({ from: from.toISOString(), to: to.toISOString(), count: rows.length, readings: rows.reverse().map(toLive) });
    }),
  );

  router.get(
    '/:id/latest',
    wrap(async (_req, res) => {
      const machine: Machine = res.locals.machine;
      const row = await SensorReading.findOne({ where: { machineId: machine.id }, order: [['ts', 'DESC']] });
      if (!row) return res.status(404).json({ error: 'no readings yet' });
      res.json(toLive(row));
    }),
  );

  // ---- simulator control (demo) ---------------------------------------------

  const controlled = (res: Response): number | null => {
    const id = (res.locals.machine as Machine).id;
    if (!fleet.has(id)) {
      res.status(409).json({ error: 'machine has no OPC UA connection configured' });
      return null;
    }
    return id;
  };

  router.post(
    '/:id/mode',
    wrap(async (req, res) => {
      const mode = req.body?.mode;
      if (!MODES.includes(mode)) return res.status(400).json({ error: `mode must be one of ${MODES.join(', ')}` });
      const id = controlled(res);
      if (id == null) return;
      await fleet.setMode(id, mode);
      res.json({ ok: true, mode });
    }),
  );

  router.post(
    '/:id/speed',
    wrap(async (req, res) => {
      const speedFactor = Number(req.body?.speedFactor);
      if (!Number.isFinite(speedFactor) || speedFactor <= 0) {
        return res.status(400).json({ error: 'speedFactor must be a number > 0' });
      }
      const id = controlled(res);
      if (id == null) return;
      await fleet.setSpeedFactor(id, speedFactor);
      res.json({ ok: true, speedFactor });
    }),
  );

  router.post(
    '/:id/reset',
    wrap(async (_req, res) => {
      const id = controlled(res);
      if (id == null) return;
      await fleet.reset(id);
      res.json({ ok: true });
    }),
  );

  hooks.extend?.(router);
  return router;
}

export function errorHandler(err: Error, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof OpcUnavailableError) {
    res.status(503).json({ error: err.message });
    return;
  }
  console.error('[api]', err);
  res.status(500).json({ error: err.message });
}
