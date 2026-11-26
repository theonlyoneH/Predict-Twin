import http from 'node:http';
import cors from 'cors';
import express from 'express';
import { Op } from 'sequelize';
import { LIMITS } from './alerts/rules';
import { AlertService } from './alerts/service';
import { config } from './config';
import { migrate } from './db/migrate';
import { EventLog } from './events';
import { Ingestor } from './ingest';
import { enabledMachines, initDb, Machine, SensorReading, sequelize } from './models';
import { OpcFleetClient } from './opcClient';
import { alertsRouter, extendWithAlerts } from './routes/alerts';
import { fleetRouter } from './routes/fleet';
import { extendWithHealth } from './routes/health';
import { errorHandler, machinesRouter, toLive } from './routes/machines';
import { insertHealth, latestHealth } from './scoring/store';
import { ScoringWorker } from './scoring/worker';
import type { HealthResult, LiveReading, WsMessage } from './types';
import { createWsHub } from './ws';

async function main(): Promise<void> {
  if (config.migrateOnStart) await migrate();
  await initDb();
  const machines = await enabledMachines();
  console.log(`[db] connected, machines: ${machines.map((m) => `${m.name}(id ${m.id})`).join(', ')}`);

  const fleet = new OpcFleetClient(
    config.opcEndpoint,
    machines.map((m) => ({ id: m.id, name: m.name, opcPrefix: m.opcPrefix ?? m.name })),
  );
  const ingestor = new Ingestor(config.ingestFlushMs);
  const liveLatest = new Map<number, LiveReading>();
  const events = new EventLog();

  const worker = new ScoringWorker({
    scorerUrl: config.scorerUrl,
    intervalMs: config.scoreIntervalMs,
    minRows: config.scoreMinRows,
    windowS: config.scoreWindowS,
    timeoutMs: config.scoreTimeoutMs,
    getMachines: () =>
      fleet.allStatuses().map((s) => ({ id: s.machineId, name: s.name, available: s.available && s.connected, speedFactor: s.speedFactor })),
    store: insertHealth,
    onHealth: (h: HealthResult) => hub.broadcast({ type: 'health', ...h }),
    onStored: (rows: HealthResult[]) => rows.forEach((h) => alerts.onHealth(h)),
    onScorerState: (s) => {
      console.log(`[scoring] scorer ${s}`);
      fleet.setScorerState(s);
    },
  });

  const alerts = new AlertService({
    broadcast: (msg) => hub.broadcast(msg),
    statuses: () => fleet.allStatuses(),
    scorerState: () => worker.getState(),
    webhookUrl: config.alertWebhookUrl,
  });

  // Resume scoring right after a restart: seed each buffer with recent readings from the DB,
  // but never with readings from before the machine's last reset (the old, worn part).
  const windowStart = Date.now() - config.scoreWindowS * 1000;
  for (const m of machines) {
    const since = new Date(Math.max(windowStart, m.lastResetAt ? m.lastResetAt.getTime() : 0));
    const rows = await SensorReading.findAll({ where: { machineId: m.id, ts: { [Op.gt]: since } }, order: [['ts', 'ASC']] });
    worker.seed(m.id, rows.map(toLive));
  }

  const app = express();
  app.use(cors());
  app.use(express.json());
  app.get('/api/status', (_req, res) => {
    const statuses = fleet.allStatuses();
    res.json({
      ok: true,
      // Phase-1 shape kept for compatibility: global connection + first machine's live fields.
      opc: { ...(statuses[0] ?? {}), connected: fleet.isConnected(), endpoint: fleet.getEndpoint() },
      machines: statuses,
      scorer: worker.getState(),
      scorerUrl: config.scorerUrl,
      wsClients: hub.clientCount(),
    });
  });
  app.get('/api/config/limits', (_req, res) => res.json(LIMITS));
  app.use('/api/alerts', alertsRouter(alerts));
  app.use(
    '/api/machines',
    machinesRouter(fleet, {
      extend: (router) => {
        extendWithHealth(router);
        extendWithAlerts(alerts)(router);
        router.get('/:id/events', async (req, res, next) => {
          try {
            const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
            res.json(await events.timeline((res.locals.machine as Machine).id, limit));
          } catch (err) {
            next(err);
          }
        });
      },
    }),
  );
  app.use(
    '/api/fleet',
    fleetRouter(
      fleet,
      {
        latestHealth: async (ids) => {
          const out = new Map<number, HealthResult>();
          const missing = ids.filter((id) => {
            const h = worker.getLatest(id);
            if (h) out.set(id, h);
            return !h;
          });
          for (const [id, h] of await latestHealth(missing)) out.set(id, h);
          return out;
        },
        alertSummary: (ids) => alerts.summary(ids),
      },
      liveLatest,
    ),
  );
  app.use(errorHandler);

  const server = http.createServer(app);
  const hub = createWsHub(server, () =>
    fleet.allStatuses().map((s): WsMessage => ({ type: 'status', machineId: s.machineId, data: s })),
  );

  fleet.on('reading', (r: LiveReading) => {
    liveLatest.set(r.machineId, r);
    ingestor.push(r);
    worker.push(r);
    alerts.onReading(r);
    hub.broadcast({ type: 'reading', machineId: r.machineId, data: r });
  });
  fleet.on('status', (s) => {
    console.log(`[opc] ${s.name} connected=${s.connected} available=${s.available} mode=${s.mode} speedFactor=${s.speedFactor}`);
    hub.broadcast({ type: 'status', machineId: s.machineId, data: s });
    events.onStatus(s);
  });
  fleet.on('reset', (machineId: number) => {
    console.log(`[opc] machine ${machineId} reset: scoring history cleared`);
    worker.reset(machineId);
    events.record(machineId, 'reset');
    Machine.update({ lastResetAt: new Date() }, { where: { id: machineId } }).catch((err) => console.error('[db] last_reset_at', err));
    alerts.onReset(machineId).catch((err) => console.error('[alerts] reset failed', err));
  });

  ingestor.start();
  await alerts.start();
  worker.start();
  await new Promise<void>((resolve) => server.listen(config.port, resolve));
  console.log(`[api] listening on http://localhost:${config.port}  (WebSocket at ws://localhost:${config.port}/ws)`);
  console.log(`[scoring] scorer ${config.scorerUrl}, every ${config.scoreIntervalMs} ms, window ${config.scoreWindowS} s`);

  // Don't block the API on the OPC server being up: connect() retries forever.
  fleet.start().catch((err) => console.error('[opc] failed to start', err));

  const shutdown = async () => {
    console.log('[api] shutting down');
    worker.stop();
    alerts.stop();
    await alerts.flush();
    await ingestor.stop();
    await fleet.stop().catch(() => undefined);
    await hub.close();
    server.close();
    await sequelize.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[api] fatal', err);
  process.exit(1);
});
