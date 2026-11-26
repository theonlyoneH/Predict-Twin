import { Router, type NextFunction, type Request, type Response } from 'express';
import { Op } from 'sequelize';
import { Machine, SensorReading } from '../models';
import { OpcMachineClient, OpcUnavailableError } from '../opcClient';
import type { LiveReading } from '../types';

const MODES = ['normal', 'degrading', 'failed'];
const DEFAULT_WINDOW_MS = 10 * 60 * 1000;
const MAX_LIMIT = 50_000;

function toLive(r: SensorReading): LiveReading {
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

function parseDate(v: unknown): Date | null {
  if (typeof v !== 'string' || v === '') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

type Handler = (req: Request, res: Response) => Promise<unknown>;
const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);

/** `clients` maps machines.id -> the OPC client controlling that machine (only M1 in phase 1). */
export function machinesRouter(clients: Map<number, OpcMachineClient>): Router {
  const router = Router();

  router.get(
    '/',
    wrap(async (_req, res) => {
      const machines = await Machine.findAll({ order: [['id', 'ASC']] });
      res.json(
        machines.map((m) => ({
          ...m.toJSON(),
          live: clients.get(m.id)?.getStatus() ?? null,
        })),
      );
    }),
  );

  // Validates :id and attaches the machine for the routes below.
  router.param('id', (req, res, next, raw) => {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'invalid machine id' });
    Machine.findByPk(id)
      .then((m) => {
        if (!m) return res.status(404).json({ error: `machine ${id} not found` });
        res.locals.machine = m;
        next();
      })
      .catch(next);
  });

  /** GET /machines/:id/readings?from=ISO&to=ISO&limit=N  (default: last 10 minutes, ascending) */
  router.get(
    '/:id/readings',
    wrap(async (req, res) => {
      const machine: Machine = res.locals.machine;
      const to = parseDate(req.query.to) ?? new Date();
      const from = parseDate(req.query.from) ?? new Date(to.getTime() - DEFAULT_WINDOW_MS);
      if (from > to) return res.status(400).json({ error: '`from` must be before `to`' });
      const limit = Math.min(Number(req.query.limit) || 5000, MAX_LIMIT);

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

  const controlled = (res: Response): OpcMachineClient | null => {
    const client = clients.get((res.locals.machine as Machine).id);
    if (!client) res.status(409).json({ error: 'machine has no OPC UA connection configured' });
    return client ?? null;
  };

  router.post(
    '/:id/mode',
    wrap(async (req, res) => {
      const mode = req.body?.mode;
      if (!MODES.includes(mode)) return res.status(400).json({ error: `mode must be one of ${MODES.join(', ')}` });
      const client = controlled(res);
      if (!client) return;
      await client.setMode(mode);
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
      const client = controlled(res);
      if (!client) return;
      await client.setSpeedFactor(speedFactor);
      res.json({ ok: true, speedFactor });
    }),
  );

  router.post(
    '/:id/reset',
    wrap(async (_req, res) => {
      const client = controlled(res);
      if (!client) return;
      await client.reset();
      res.json({ ok: true });
    }),
  );

  return router;
}

export function errorHandler(err: Error, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof OpcUnavailableError) {
    res.status(503).json({ error: err.message });
    return;
  }
  console.error('[api]', err);
  res.status(500).json({ error: err.message });
}
