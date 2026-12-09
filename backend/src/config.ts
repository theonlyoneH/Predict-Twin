import 'dotenv/config';
import { resolve } from 'node:path';

const num = (v: string | undefined, d: number) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
const bool = (v: string | undefined, d: boolean) => (v == null || v === '' ? d : !/^(0|false|no|off)$/i.test(v));

export const config = {
  port: num(process.env.PORT, 4000),
  // extra browser origins allowed to call the API (comma separated); the UI itself is same-origin
  corsOrigins: (process.env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://predict:predict@localhost:5432/predict_twin',
  migrateOnStart: bool(process.env.MIGRATE_ON_START, true),
  ingestFlushMs: num(process.env.INGEST_FLUSH_MS, 1500),
  // OPC UA client security defaults (each connection can override them in its settings)
  opcuaSecurityMode: (['None', 'Sign', 'SignAndEncrypt'].includes(process.env.OPCUA_SECURITY_MODE ?? '') ? process.env.OPCUA_SECURITY_MODE : 'None') as 'None' | 'Sign' | 'SignAndEncrypt',
  opcuaSecurityPolicy: process.env.OPCUA_SECURITY_POLICY || 'Basic256Sha256',
  opcuaUser: process.env.OPCUA_USER || null,
  opcuaPassword: process.env.OPCUA_PASSWORD || null,

  // Live scoring (WS3)
  scorerUrl: (process.env.SCORER_URL ?? 'http://localhost:8000').replace(/\/$/, ''),
  scoreIntervalMs: num(process.env.SCORE_INTERVAL_MS, 5000),
  scoreMinRows: num(process.env.SCORE_MIN_ROWS, 30),
  scoreWindowS: num(process.env.SCORE_WINDOW_S, 300),
  scoreTimeoutMs: num(process.env.SCORE_TIMEOUT_MS, 4000),
  // machines per POST /score/batch (one model call for all of them); 1 = one /score per machine
  scoreBatch: Math.max(1, Math.round(num(process.env.SCORE_BATCH, 25))),
  // /score requests in flight at once. Requests beyond the scorer's worker processes only queue inside it (one
  // process scores one at a time), so batches default to 2 (one computing, one in transfer); single /score to 4.
  // With SCORER_WORKERS=N set it to about N + 1. See scripts/loadtest-results.md.
  scoreConcurrency: num(process.env.SCORE_CONCURRENCY, Math.round(num(process.env.SCORE_BATCH, 25)) > 1 ? 2 : 4),
  // Real-speed RUL: 10-minute health history sent with each /score call (max 4320 buckets = 30 days)
  historyBucketS: 600,
  historyMaxBuckets: num(process.env.HISTORY_MAX_BUCKETS, 4320),

  // Alerts: webhook / email / SMS settings are read in alerts/notify.ts

  // Generated digital twins: uploaded / generated 3D models, optional text/image-to-3D service
  twinDir: process.env.TWIN_DIR || resolve(__dirname, '..', 'data', 'twins'),
  twinMaxMb: num(process.env.TWIN_MAX_MB, 60),
  localGenUrl: (process.env.TWIN_GEN_URL || 'http://localhost:8100').replace(/\/$/, ''),
  meshyApiKey: process.env.MESHY_API_KEY || null,
  meshyBaseUrl: process.env.MESHY_BASE_URL || 'https://api.meshy.ai',
  meshyAiModel: process.env.MESHY_AI_MODEL || 'latest',
  meshyTextureModel: process.env.MESHY_TEXTURE_MODEL || 'meshy-6-lite',
};
