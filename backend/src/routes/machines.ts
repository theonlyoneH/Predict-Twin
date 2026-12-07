import { Router, type NextFunction, type Request, type Response } from 'express';
import { QueryTypes } from 'sequelize';
import { DeviceUnavailableError, type FleetManager } from '../devices/manager';
import { getMachineConfig, getProfile, listConnections, listMachineConfigs, replaceSensors, validateSensors, ValidationError } from '../devices/store';
import type { MachineConfig } from '../devices/types';
import { Machine, sequelize } from '../models';
import { readingsRange } from '../readings';
import { bucketedReadings } from './health';
import { HttpError, parseLimit, parseRange, wrap } from './util';

export { HttpError, parseDate, parseLimit, parseRange, wrap } from './util';

const MODES = ['normal', 'degrading', 'failed'];
const NAME_RE = /^[A-Za-z][A-Za-z0-9 _-]{0,39}$/;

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
  /** Extra per-machine routes (health, alerts, events) mounted on the same router. */
  extend?: (router: Router) => void;
  /** Called after a machine was created/updated/deleted (rules, scoring state …). */
  onChanged?: (machineId: number) => void;
  /** Train a model for a machine; returns the scorer's report. */
  train?: (m: MachineConfig, body: Record<string, unknown>) => Promise<unknown>;
  /** Awaited after a machine was saved (before the response), e.g. to regenerate its twin. */
  afterSave?: (machineId: number) => Promise<void>;
  /** Awaited after a machine was deleted. */
  afterDelete?: (machineId: number) => Promise<void>;
  /** Model / learning status for the Settings tab. */
  modelInfo?: (m: MachineConfig) => Promise<unknown>;
}

/** Body -> validated machine fields + sensors (sensors only when `sensors` is present). */
async function parseMachineBody(body: Record<string, unknown>, existing?: MachineConfig) {
  const name = body.name != null ? String(body.name).trim() : existing?.name;
  if (!name || !NAME_RE.test(name)) throw new ValidationError('name: letters, digits, space, - or _, starting with a letter (max 40)');
  const connectionId = body.connectionId !== undefined ? (body.connectionId == null ? null : Number(body.connectionId)) : (existing?.connectionId ?? null);
  const conns = await listConnections();
  const conn = connectionId == null ? undefined : conns.find((c) => c.id === connectionId);
  if (connectionId != null && !conn) throw new ValidationError('unknown connection');
  const profile = body.profile != null ? String(body.profile) : (existing?.profile ?? 'custom');
  const prof = getProfile(profile);
  if (!prof) throw new ValidationError(`unknown profile ${profile}`);
  const sensors = body.sensors !== undefined ? (conn ? validateSensors(conn.kind, body.sensors) : (() => { throw new ValidationError('pick a connection before adding sensors'); })()) : undefined;
  const opcPrefix = body.opcPrefix !== undefined ? (body.opcPrefix ? String(body.opcPrefix).trim() : null) : (existing?.opcPrefix ?? null);
  if (opcPrefix && !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(opcPrefix)) throw new ValidationError('node prefix: letters, digits, - or _');
  return {
    name,
    location: body.location !== undefined ? (String(body.location ?? '').trim() || null) : (existing?.location ?? null),
    description: body.description !== undefined ? (String(body.description ?? '').trim() || null) : (existing?.description ?? null),
    profile,
    twin: body.twin != null ? String(body.twin) : (existing?.twin ?? prof.twin),
    connectionId,
    simulated: body.simulated !== undefined ? !!body.simulated : (existing?.simulated ?? false),
    opcPrefix,
    enabled: body.enabled !== undefined ? !!body.enabled : (existing?.enabled ?? true),
    sensors,
  };
}

export function machinesRouter(fleet: FleetManager, hooks: MachineRouterHooks = {}): Router {
  const router = Router();
  router.param('id', machineParam);

  /** All machines (also disabled ones) with their config and live status. */
  router.get(
    '/',
    wrap(async (_req, res) => {
      const ms = await listMachineConfigs();
      res.json(ms.map((m) => ({ ...m, live: fleet.getStatus(m.id) })));
    }),
  );

  /** Create a machine (from a profile or custom). */
  router.post(
    '/',
    wrap(async (req, res) => {
      const b = await parseMachineBody(req.body ?? {});
      if (!b.sensors) throw new ValidationError('add at least one sensor');
      if (b.simulated && b.profile === 'pump') {
        if (!b.opcPrefix) b.opcPrefix = b.name.replace(/[^A-Za-z0-9_-]/g, '_');
        const rate = Number(req.body?.wearRate) > 0 ? Number(req.body.wearRate) : 1;
        await fleet.addSimulatedPump(b.connectionId!, b.opcPrefix, rate);
      }
      const id = await sequelize.transaction(async (t) => {
        const [row] = await sequelize.query<{ id: number }>(
          `INSERT INTO machines (name, location, description, profile, twin, connection_id, simulated, opc_prefix, enabled)
           VALUES (:name, :location, :description, :profile, :twin, :connectionId, :simulated, :opcPrefix, :enabled) RETURNING id`,
          { replacements: { ...b, sensors: undefined }, type: QueryTypes.SELECT, transaction: t },
        );
        await replaceSensors(row.id, b.sensors!, t);
        return row.id;
      }).catch((e) => {
        if (/unique/i.test((e as Error).message)) throw new ValidationError(`a machine called ${b.name} already exists`);
        throw e;
      });
      await hooks.afterSave?.(id);
      await fleet.reload();
      hooks.onChanged?.(id);
      res.status(201).json(await getMachineConfig(id));
    }),
  );

  router.get(
    '/:id/config',
    wrap(async (_req, res) => {
      res.json(await getMachineConfig((res.locals.machine as Machine).id));
    }),
  );

  /** Edit name/location/connection/enabled and (optionally) the sensor list. */
  router.patch(
    '/:id',
    wrap(async (req, res) => {
      const id = (res.locals.machine as Machine).id;
      const existing = (await getMachineConfig(id))!;
      const b = await parseMachineBody(req.body ?? {}, existing);
      await sequelize.transaction(async (t) => {
        await sequelize.query(
          `UPDATE machines SET name = :name, location = :location, description = :description, profile = :profile, twin = :twin,
             connection_id = :connectionId, simulated = :simulated, opc_prefix = :opcPrefix, enabled = :enabled WHERE id = :id`,
          { replacements: { ...b, sensors: undefined, id }, transaction: t },
        );
        if (b.sensors) await replaceSensors(id, b.sensors, t);
      }).catch((e) => {
        if (/unique/i.test((e as Error).message)) throw new ValidationError(`a machine called ${b.name} already exists`);
        throw e;
      });
      await hooks.afterSave?.(id);
      await fleet.reload();
      hooks.onChanged?.(id);
      res.json(await getMachineConfig(id));
    }),
  );

  /** Delete a machine and all of its data. */
  router.delete(
    '/:id',
    wrap(async (_req, res) => {
      const id = (res.locals.machine as Machine).id;
      await sequelize.transaction(async (t) => {
        await sequelize.query(`DELETE FROM alerts WHERE machine_id = :id`, { replacements: { id }, transaction: t });
        await sequelize.query(`DELETE FROM machines WHERE id = :id`, { replacements: { id }, transaction: t });
      });
      await hooks.afterDelete?.(id);
      await fleet.reload();
      hooks.onChanged?.(id);
      res.json({ ok: true });
    }),
  );

  /** GET /machines/:id/readings?from=ISO&to=ISO&limit=N&bucket=  (default: last 10 minutes, ascending) */
  router.get(
    '/:id/readings',
    wrap(async (req, res) => {
      const machine: Machine = res.locals.machine;
      const cfg = fleet.getMachine(machine.id) ?? (await getMachineConfig(machine.id));
      const bucketed = await bucketedReadings(machine.id, cfg?.sensors.map((s) => s.key) ?? [], req.query);
      if (bucketed) return res.json(bucketed);
      const { from, to } = parseRange(req.query);
      const readings = await readingsRange(machine.id, from, to, parseLimit(req.query.limit));
      res.json({ from: from.toISOString(), to: to.toISOString(), count: readings.length, readings });
    }),
  );

  router.get(
    '/:id/latest',
    wrap(async (_req, res) => {
      const machine: Machine = res.locals.machine;
      const [row] = await readingsRange(machine.id, new Date(0), new Date(), 1);
      if (!row) return res.status(404).json({ error: 'no readings yet' });
      res.json(row);
    }),
  );

  // ---- model -----------------------------------------------------------------------------

  router.get(
    '/:id/model',
    wrap(async (_req, res) => {
      const cfg = await getMachineConfig((res.locals.machine as Machine).id);
      res.json(hooks.modelInfo ? await hooks.modelInfo(cfg!) : {});
    }),
  );

  router.post(
    '/:id/train',
    wrap(async (req, res) => {
      if (!hooks.train) throw new HttpError(501, 'training is not available');
      const cfg = await getMachineConfig((res.locals.machine as Machine).id);
      res.json(await hooks.train(cfg!, req.body ?? {}));
    }),
  );

  // ---- simulator control (simulated machines only) -----------------------------------------

  const running = (res: Response): number => {
    const id = (res.locals.machine as Machine).id;
    if (!fleet.has(id)) throw new HttpError(409, 'machine is not running (disabled or no connection)');
    return id;
  };

  router.post(
    '/:id/mode',
    wrap(async (req, res) => {
      const mode = req.body?.mode;
      if (!MODES.includes(mode)) return res.status(400).json({ error: `mode must be one of ${MODES.join(', ')}` });
      await fleet.setMode(running(res), mode);
      res.json({ ok: true, mode });
    }),
  );

  router.post(
    '/:id/speed',
    wrap(async (req, res) => {
      const speedFactor = Number(req.body?.speedFactor);
      if (!Number.isFinite(speedFactor) || speedFactor <= 0) return res.status(400).json({ error: 'speedFactor must be a number > 0' });
      await fleet.setSpeedFactor(running(res), speedFactor);
      res.json({ ok: true, speedFactor });
    }),
  );

  /** Set a simulation knob of a simulated machine (e.g. { "key": "fanOk", "value": false }). */
  router.post(
    '/:id/knob',
    wrap(async (req, res) => {
      const key = String(req.body?.key ?? '');
      await fleet.setKnob(running(res), key, req.body?.value);
      res.json({ ok: true, key, value: req.body?.value });
    }),
  );

  router.post(
    '/:id/reset',
    wrap(async (_req, res) => {
      await fleet.reset(running(res));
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
  if (err instanceof ValidationError) {
    res.status(400).json({ error: err.message });
    return;
  }
  if (err instanceof DeviceUnavailableError) {
    res.status(503).json({ error: err.message });
    return;
  }
  console.error('[api]', err);
  res.status(500).json({ error: err.message });
}
