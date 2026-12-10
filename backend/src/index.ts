import http from 'node:http';
import { Client as PgClient } from 'pg';
import cors from 'cors';
import express from 'express';
import { LIMITS, thresholdRulesFor, type Rule } from './alerts/rules';
import { buildChannels, Notifier, notifyConfigFromEnv } from './alerts/notify';
import { AlertService } from './alerts/service';
import { Auth, authOptionsFromEnv } from './auth';
import { PgUserStore } from './users';
import { config } from './config';
import { migrate } from './db/migrate';
import { FleetManager } from './devices/manager';
import { getProfile, ValidationError } from './devices/store';
import type { MachineConfig } from './devices/types';
import { EventLog } from './events';
import { Ingestor } from './ingest';
import { QueryTypes } from 'sequelize';
import { initDb, Machine, sequelize } from './models';
import { baselineCount, healthyRows, readingsRange } from './readings';
import { alertsRouter, extendWithAlerts } from './routes/alerts';
import { configRouter } from './routes/config';
import { fleetRouter } from './routes/fleet';
import { systemRouter } from './routes/system';
import { piLabRouter } from './routes/piLab';
import { Retention, retentionSettingsFromEnv, type Sql } from './retention';
import { extendWithHealth } from './routes/health';
import { errorHandler, machinesRouter } from './routes/machines';
import { HealthHistory } from './scoring/history';
import { historySince, insertHealth, latestHealth, upsertHistory } from './scoring/store';
import { ScoringWorker } from './scoring/worker';
import type { HealthResult, LiveReading, WsMessage } from './types';
import { TwinService } from './twin/service';
import { createWsHub } from './ws';

async function lastResetAt(id: number): Promise<Date | null> {
  const m = await Machine.findByPk(id);
  return m?.lastResetAt ?? null;
}

/** Start of the machine's current wear trend: its last reset, model training or speed change. */
async function trendStart(id: number): Promise<Date | null> {
  const [row] = await sequelize.query<{ ts: Date | null }>(
    `SELECT max(ts) AS ts FROM machine_events WHERE machine_id = :id AND kind IN ('reset', 'model_trained', 'speed')`,
    { replacements: { id }, type: QueryTypes.SELECT },
  );
  const reset = await lastResetAt(id);
  const t = Math.max(reset?.getTime() ?? 0, row?.ts ? new Date(row.ts).getTime() : 0);
  return t ? new Date(t) : null;
}

async function main(): Promise<void> {
  if (config.migrateOnStart) await migrate();
  await initDb();

  const fleet = new FleetManager();
  const ingestor = new Ingestor(config.ingestFlushMs);
  const liveLatest = new Map<number, LiveReading>();
  const events = new EventLog();
  const rulesCache = new Map<number, Rule[]>();
  const thresholdRules = (id: number) => {
    let r = rulesCache.get(id);
    if (!r) {
      r = thresholdRulesFor(fleet.getMachine(id));
      rulesCache.set(id, r);
    }
    return r;
  };
  fleet.on('config', () => rulesCache.clear());

  // 10-minute health history since each machine's trend start, for real-speed RUL (migration 010)
  const history = new HealthHistory(config.historyBucketS, config.historyMaxBuckets);
  /** Trend restarts not yet in machine_events (they are recorded asynchronously). */
  const trendRestart = new Map<number, number>();
  const seedHistory = async (id: number) => {
    const start = Math.max((await trendStart(id))?.getTime() ?? 0, trendRestart.get(id) ?? 0);
    history.seed(id, await historySince(id, new Date(start), config.historyMaxBuckets));
  };
  const restartTrend = (id: number) => {
    trendRestart.set(id, Date.now());
    history.reset(id);
  };

  const worker = new ScoringWorker({
    scorerUrl: config.scorerUrl,
    intervalMs: config.scoreIntervalMs,
    minRows: config.scoreMinRows,
    windowS: config.scoreWindowS,
    timeoutMs: config.scoreTimeoutMs,
    concurrency: config.scoreConcurrency,
    batchSize: config.scoreBatch,
    featuresFor: (id) => fleet.featuresFor(id),
    getMachines: () =>
      fleet.allStatuses().map((s) => ({
        id: s.machineId,
        name: s.name,
        available: s.available && s.connected,
        speedFactor: s.speedFactor,
        features: fleet.featuresFor(s.machineId),
        profile: s.profile,
      })),
    store: async (rows) => {
      await insertHealth(rows);
      await upsertHistory(history.add(rows)).catch((err) => console.error('[db] health_history', err));
    },
    historyFor: (id) => history.points(id),
    historyBucketS: config.historyBucketS,
    onStored: (rows) => rows.forEach((h) => alerts.onHealth(h)),
    onHealth: (h: HealthResult) => hub.broadcast({ type: 'health', ...h }),
    onScorerState: (s) => {
      console.log(`[scoring] scorer ${s}`);
      fleet.setScorerState(s);
    },
    onModel: (id, status, version) => fleet.setModelInfo(id, status, version),
  });

  const notifyCfg = notifyConfigFromEnv();
  const notifier = new Notifier(buildChannels(notifyCfg), notifyCfg.cooldownMs);
  if (notifier.channels.length) console.log(`[alerts] notifications: ${notifier.channels.map((c) => `${c.name} (${c.min}+)`).join(', ')}`);
  const alerts = new AlertService({
    broadcast: (msg) => hub.broadcast(msg),
    statuses: () => fleet.allStatuses(),
    scorerState: () => worker.getState(),
    notifier,
    thresholdRules,
  });

  /** Seed a machine's scoring buffer with recent readings, never from before its last reset. */
  const seed = async (id: number) => {
    const reset = await lastResetAt(id);
    const since = new Date(Math.max(Date.now() - config.scoreWindowS * 1000, reset ? reset.getTime() + 1 : 0));
    worker.seed(id, await readingsRange(id, since, new Date(), config.scoreWindowS + 60));
  };

  // ---- model training & status -------------------------------------------------------------
  const modelInfo = async (m: MachineConfig) => {
    const st = fleet.getStatus(m.id);
    const reset = await lastResetAt(m.id);
    const profile = getProfile(m.profile);
    const minutes = profile?.model.baselineMinutes ?? 30;
    const rows = await baselineCount(m.id, reset);
    return {
      status: st?.modelStatus ?? 'unknown',
      version: st?.modelVersion ?? null,
      features: fleet.featuresFor(m.id),
      pretrained: profile?.model.pretrained ?? null,
      baseline: { rows, neededRows: minutes * 60, minutes, since: reset?.toISOString() ?? null },
      help: profile?.model.baselineHelp ?? null,
    };
  };

  const train = async (m: MachineConfig, body: Record<string, unknown>) => {
    const features = m.sensors.filter((s) => s.modelFeature && s.kind === 'analog').map((s) => s.key);
    if (features.length < 1) throw new ValidationError('mark at least one analog sensor as "use in model"');
    const reset = await lastResetAt(m.id);
    const minutes = Number(body.minutes) > 0 ? Number(body.minutes) : null;
    const to = new Date();
    const from = minutes ? new Date(to.getTime() - minutes * 60_000) : (reset ?? new Date(to.getTime() - 6 * 3600_000));
    const rows = (await healthyRows(m.id, from, to)).filter((r) => features.every((f) => typeof r.values[f] === 'number'));
    if (rows.length < 300) throw new ValidationError(`only ${rows.length} healthy rows since ${from.toISOString()}; collect at least 5 minutes (300 rows)`);
    const profile = getProfile(m.profile);
    const residual = profile?.model.residual && features.includes(profile.model.residual.target) ? profile.model.residual : null;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 120_000);
    try {
      const res = await fetch(`${config.scorerUrl}/train`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          machine: m.name,
          features,
          residual,
          readings: rows.map((r) => ({ ts: r.ts, ...Object.fromEntries(features.map((f) => [f, r.values[f]])) })),
        }),
        signal: ctrl.signal,
      });
      const out = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new ValidationError(`training failed: ${JSON.stringify(out.detail ?? out)}`);
      worker.reset(m.id);
      restartTrend(m.id);
      await seed(m.id);
      events.record(m.id, 'model_trained', { rows: rows.length, from: from.toISOString(), to: to.toISOString(), version: out.model_version });
      return out;
    } finally {
      clearTimeout(t);
    }
  };

  // ---- data retention (migration 012) ----------------------------------------------------------
  const sql: Sql = async <T,>(text: string, bind: unknown[] = []) =>
    (await sequelize.query(text, { bind, type: QueryTypes.SELECT })) as T[];
  const retention = new Retention(sql, retentionSettingsFromEnv(), async () => {
    const client = new PgClient({ connectionString: config.databaseUrl });
    await client.connect();
    return {
      sql: async <T,>(text: string, params: unknown[] = []) => (await client.query(text, params)).rows as T[],
      close: () => client.end(),
    };
  });

  // ---- HTTP ------------------------------------------------------------------------------------
  const twins = new TwinService();
  const auth = new Auth(authOptionsFromEnv(), new PgUserStore(sequelize));
  await auth.init();
  if (!auth.enabled) console.warn('[auth] no admin (AUTH_ADMIN_PASSWORD or a user in the app): the API is OPEN (anyone can control machines). Set it outside development.');
  else console.log(`[auth] login required (${auth.summary()})`);
  const app = express();
  // behind nginx (Docker) set TRUST_PROXY=uniquelocal so the login lockout sees the real client address
  app.set('trust proxy', process.env.TRUST_PROXY || 'loopback');
  // same-origin UI (Vite proxy / nginx); CORS only for explicitly allowed origins
  if (config.corsOrigins.length) app.use(cors({ origin: config.corsOrigins, credentials: true }));
  // photos for image-to-3D are sent as data URIs
  app.use('/api/machines/:id/twin/generate', express.json({ limit: '25mb' }));
  app.use(express.json({ limit: '2mb' }));
  app.use('/api/auth', auth.router());
  app.use('/api', auth.guard());
  app.use('/api/users', auth.usersRouter());
  app.get('/api/status', (_req, res) => {
    const statuses = fleet.allStatuses();
    res.json({
      ok: true,
      // Phase-1 shape kept for compatibility: first machine's live fields + overall connection.
      opc: { ...(statuses[0] ?? {}), connected: fleet.isConnected() },
      machines: statuses,
      scorer: worker.getState(),
      scorerUrl: config.scorerUrl,
      wsClients: hub.clientCount(),
    });
  });
  app.get('/api/config/limits', (_req, res) => res.json(LIMITS));
  app.use('/api', configRouter(fleet));
  app.use('/api/alerts', alertsRouter(alerts));
  app.use('/api/system', systemRouter(retention));
  app.use('/api/pi-lab', piLabRouter());
  app.use(
    '/api/machines',
    machinesRouter(fleet, {
      extend: (router) => {
        extendWithHealth(router);
        twins.extend(router);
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
      onChanged: (id) => {
        rulesCache.delete(id);
        worker.reset(id);
        void seed(id);
      },
      afterSave: (id) => twins.sync(id),
      afterDelete: (id) => twins.deleteFiles(id),
      train,
      modelInfo,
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
  const hub = createWsHub(server, (req) => auth.userOf(req) != null, () => fleet.allStatuses().map((s): WsMessage => ({ type: 'status', machineId: s.machineId, data: s })));

  fleet.on('reading', (r: LiveReading) => {
    liveLatest.set(r.machineId, r);
    ingestor.push(r);
    worker.push(r);
    alerts.onReading(r);
    hub.broadcast({ type: 'reading', machineId: r.machineId, data: r });
  });
  const lastSpeed = new Map<number, number>();
  fleet.on('status', (s) => {
    hub.broadcast({ type: 'status', machineId: s.machineId, data: s });
    events.onStatus(s);
    // wall-clock seconds mean something else after a simulator speed change: the history trend starts again
    const prevSpeed = lastSpeed.get(s.machineId);
    if (s.speedFactor != null) {
      if (prevSpeed != null && prevSpeed !== s.speedFactor) restartTrend(s.machineId);
      lastSpeed.set(s.machineId, s.speedFactor);
    }
  });
  fleet.on('reset', (machineId: number) => {
    console.log(`[fleet] machine ${machineId} reset: scoring history cleared`);
    worker.reset(machineId);
    restartTrend(machineId);
    events.record(machineId, 'reset');
    Machine.update({ lastResetAt: new Date() }, { where: { id: machineId } }).catch((err) => console.error('[db] last_reset_at', err));
    alerts.onReset(machineId).catch((err) => console.error('[alerts] reset failed', err));
  });

  ingestor.start();
  await alerts.start();
  await new Promise<void>((resolve) => server.listen(config.port, resolve));
  console.log(`[api] listening on http://localhost:${config.port}  (WebSocket at ws://localhost:${config.port}/ws)`);

  const generated = await twins.ensureAll();
  if (generated) console.log(`[twin] generated digital twins for ${generated} machine(s)`);
  await fleet.start();
  for (const id of fleet.machineIds()) {
    await seed(id);
    await seedHistory(id);
  }
  worker.start();
  retention.start();
  console.log(
    retention.enabled
      ? `[retention] keeping ${retention.settings.rawDays || 'all'} days of readings / health scores, ${retention.settings.historyDays || 'all'} days of 10-minute history`
      : '[retention] off: all data is kept (RETENTION_RAW_DAYS / RETENTION_HISTORY_DAYS)',
  );
  console.log(`[fleet] ${fleet.allStatuses().map((s) => `${s.name} (${s.connectionKind ?? 'no connection'})`).join(', ')}`);
  console.log(`[scoring] scorer ${config.scorerUrl}, every ${config.scoreIntervalMs} ms, window ${config.scoreWindowS} s`);

  const shutdown = async () => {
    console.log('[api] shutting down');
    worker.stop();
    retention.stop();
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
