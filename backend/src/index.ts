import http from 'node:http';
import cors from 'cors';
import express from 'express';
import { config } from './config';
import { migrate } from './db/migrate';
import { Ingestor } from './ingest';
import { enabledMachines, initDb, sequelize } from './models';
import { OpcFleetClient } from './opcClient';
import { fleetRouter } from './routes/fleet';
import { errorHandler, machinesRouter } from './routes/machines';
import type { LiveReading, WsMessage } from './types';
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
      scorer: statuses[0]?.scorer ?? 'unknown',
      wsClients: hub.clientCount(),
    });
  });
  app.use('/api/machines', machinesRouter(fleet));
  app.use(
    '/api/fleet',
    fleetRouter(
      fleet,
      { latestHealth: async () => new Map(), alertSummary: async () => new Map() },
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
    hub.broadcast({ type: 'reading', machineId: r.machineId, data: r });
  });
  fleet.on('status', (s) => {
    console.log(`[opc] ${s.name} connected=${s.connected} available=${s.available} mode=${s.mode} speedFactor=${s.speedFactor}`);
    hub.broadcast({ type: 'status', machineId: s.machineId, data: s });
  });

  ingestor.start();
  await new Promise<void>((resolve) => server.listen(config.port, resolve));
  console.log(`[api] listening on http://localhost:${config.port}  (WebSocket at ws://localhost:${config.port}/ws)`);

  // Don't block the API on the OPC server being up: connect() retries forever.
  fleet.start().catch((err) => console.error('[opc] failed to start', err));

  const shutdown = async () => {
    console.log('[api] shutting down');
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
