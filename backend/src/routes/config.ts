/** /api/profiles and /api/connections (data sources): list, create, edit, delete, test, browse. */
import { Router } from 'express';
import { QueryTypes } from 'sequelize';
import { describe, type FleetManager } from '../devices/manager';
import { probeOpcUa } from '../devices/opcua';
import { probeIoTCore, probeModbus } from '../devices/polling';
import { listConnections, loadProfiles, validateConnection, ValidationError } from '../devices/store';
import type { IoTCoreConnConfig, ModbusConnConfig } from '../devices/types';
import { sequelize } from '../models';
import { HttpError, wrap } from './util';

/** Stored OPC UA passwords never leave the backend: the API shows "********" instead. */
export const SECRET_MASK = '********';
function masked<T extends { config: unknown } | undefined>(c: T): T {
  if (!c) return c;
  const cfg = c.config as Record<string, unknown>;
  return cfg && typeof cfg.password === 'string' ? { ...c, config: { ...cfg, password: SECRET_MASK } } : c;
}
/** On edit, an unchanged (masked) or omitted password keeps the stored one, as long as the user name is the same. */
function keepSecret(next: unknown, cur: unknown): unknown {
  if (!next || typeof next !== 'object') return next;
  const n = { ...(next as Record<string, unknown>) };
  const c = (cur ?? {}) as Record<string, unknown>;
  if ((n.password === undefined || n.password === SECRET_MASK) && n.username === c.username) n.password = c.password;
  if (n.password === SECRET_MASK) delete n.password;
  return n;
}

export function configRouter(fleet: FleetManager): Router {
  const router = Router();

  router.get('/profiles', (_req, res) => res.json(loadProfiles()));

  router.get(
    '/connections',
    wrap(async (_req, res) => {
      const conns = await listConnections();
      const [counts] = (await sequelize.query(`SELECT connection_id, count(*)::int AS n FROM machines GROUP BY 1`)) as [{ connection_id: number; n: number }[], unknown];
      res.json(conns.map((c) => ({ ...masked(c), address: describe(c), machines: counts.find((x) => x.connection_id === c.id)?.n ?? 0 })));
    }),
  );

  router.post(
    '/connections',
    wrap(async (req, res) => {
      const name = String(req.body?.name ?? '').trim();
      if (!name || name.length > 60) throw new ValidationError('connection name is required (max 60)');
      const { kind, config } = validateConnection(req.body?.kind, req.body?.config);
      const [row] = await sequelize
        .query<{ id: number }>(`INSERT INTO connections (name, kind, config) VALUES (:name, :kind, CAST(:config AS jsonb)) RETURNING id`, {
          replacements: { name, kind, config: JSON.stringify(config) },
          type: QueryTypes.SELECT,
        })
        .catch((e) => {
          if (/unique/i.test((e as Error).message)) throw new ValidationError(`a connection called "${name}" already exists`);
          throw e;
        });
      res.status(201).json(masked((await listConnections()).find((c) => c.id === row.id)));
    }),
  );

  router.patch(
    '/connections/:cid',
    wrap(async (req, res) => {
      const id = Number(req.params.cid);
      const cur = (await listConnections()).find((c) => c.id === id);
      if (!cur) throw new HttpError(404, 'connection not found');
      const name = req.body?.name != null ? String(req.body.name).trim() : cur.name;
      const { kind, config } = validateConnection(req.body?.kind ?? cur.kind, keepSecret(req.body?.config, cur.config) ?? cur.config);
      if (kind !== cur.kind) throw new ValidationError('the kind of a connection cannot change; create a new one');
      const enabled = req.body?.enabled != null ? !!req.body.enabled : cur.enabled;
      await sequelize.query(`UPDATE connections SET name = :name, config = CAST(:config AS jsonb), enabled = :enabled WHERE id = :id`, {
        replacements: { id, name, config: JSON.stringify(config), enabled },
      });
      await fleet.reload();
      res.json(masked((await listConnections()).find((c) => c.id === id)));
    }),
  );

  router.delete(
    '/connections/:cid',
    wrap(async (req, res) => {
      const id = Number(req.params.cid);
      const [used] = await sequelize.query<{ n: number }>(`SELECT count(*)::int AS n FROM machines WHERE connection_id = :id`, {
        replacements: { id },
        type: QueryTypes.SELECT,
      });
      if (used.n > 0) throw new HttpError(409, `still used by ${used.n} machine(s); move or delete them first`);
      await sequelize.query(`DELETE FROM connections WHERE id = :id`, { replacements: { id } });
      res.json({ ok: true });
    }),
  );

  /** One-shot test of a (possibly unsaved) connection: OPC UA browses the root, Modbus reads registers, IoT Core reads pdin. */
  router.post(
    '/connections/test',
    wrap(async (req, res) => {
      const { kind, config } = validateConnection(req.body?.kind, req.body?.config);
      if (kind === 'opcua') return res.json(await probeOpcUa(String(config.endpoint), req.body?.nodeId, config));
      if (kind === 'modbus') {
        const reg = Number(req.body?.register ?? 0);
        const count = Math.min(Math.max(Number(req.body?.count ?? 8), 1), 125);
        return res.json(await probeModbus(config as unknown as ModbusConnConfig, reg, count, req.body?.table === 'input' ? 'input' : 'holding'));
      }
      return res.json(await probeIoTCore(config as unknown as IoTCoreConnConfig));
    }),
  );

  /** Browse a saved OPC UA connection's address space. */
  router.get(
    '/connections/:cid/browse',
    wrap(async (req, res) => {
      const nodeId = typeof req.query.nodeId === 'string' && req.query.nodeId ? req.query.nodeId : undefined;
      res.json(await fleet.browse(Number(req.params.cid), nodeId));
    }),
  );

  return router;
}
