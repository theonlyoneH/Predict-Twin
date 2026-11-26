import http from 'node:http';
import cors from 'cors';
import express from 'express';
import { config } from './config';
import { Ingestor } from './ingest';
import { initDb, sequelize } from './models';
import { OpcMachineClient } from './opcClient';
import { errorHandler, machinesRouter } from './routes/machines';
import { createWsHub } from './ws';

async function main(): Promise<void> {
  const machine = await initDb(config.machineName);
  console.log(`[db] connected, machine "${machine.name}" has id ${machine.id}`);

  const opc = new OpcMachineClient(config.opcEndpoint, config.opcMachine, machine.id);
  const clients = new Map([[machine.id, opc]]);
  const ingestor = new Ingestor(config.ingestFlushMs);

  const app = express();
  app.use(cors());
  app.use(express.json());
  app.get('/api/status', (_req, res) => res.json({ ok: true, opc: opc.getStatus(), wsClients: hub.clientCount() }));
  app.use('/api/machines', machinesRouter(clients));
  app.use(errorHandler);

  const server = http.createServer(app);
  const hub = createWsHub(server, () => opc.getStatus());

  opc.on('reading', (r) => {
    ingestor.push(r);
    hub.broadcast({ type: 'reading', data: r });
  });
  opc.on('status', (s) => {
    console.log(`[opc] status connected=${s.connected} mode=${s.mode} speedFactor=${s.speedFactor}`);
    hub.broadcast({ type: 'status', data: s });
  });

  ingestor.start();
  await new Promise<void>((resolve) => server.listen(config.port, resolve));
  console.log(`[api] listening on http://localhost:${config.port}  (WebSocket at ws://localhost:${config.port}/ws)`);

  // Don't block the API on the OPC server being up: connect() retries forever.
  opc.start().catch((err) => console.error('[opc] failed to start', err));

  const shutdown = async () => {
    console.log('[api] shutting down');
    await ingestor.stop();
    await opc.stop().catch(() => undefined);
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
