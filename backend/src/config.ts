import 'dotenv/config';
import { resolve } from 'node:path';

const num = (v: string | undefined, d: number) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
const bool = (v: string | undefined, d: boolean) => (v == null || v === '' ? d : !/^(0|false|no|off)$/i.test(v));

export const config = {
  port: num(process.env.PORT, 4000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://predict:predict@localhost:5432/predict_twin',
  migrateOnStart: bool(process.env.MIGRATE_ON_START, true),
  opcEndpoint: process.env.OPCUA_ENDPOINT ?? 'opc.tcp://localhost:4840/UA/PredictTwin',
  ingestFlushMs: num(process.env.INGEST_FLUSH_MS, 1500),

  // Live scoring (WS3)
  scorerUrl: (process.env.SCORER_URL ?? 'http://localhost:8000').replace(/\/$/, ''),
  scoreIntervalMs: num(process.env.SCORE_INTERVAL_MS, 5000),
  scoreMinRows: num(process.env.SCORE_MIN_ROWS, 30),
  scoreWindowS: num(process.env.SCORE_WINDOW_S, 300),
  scoreTimeoutMs: num(process.env.SCORE_TIMEOUT_MS, 4000),

  // Alerts (WS4)
  alertWebhookUrl: process.env.ALERT_WEBHOOK_URL || null,

  // Generated digital twins: uploaded / generated 3D models, optional text/image-to-3D service
  twinDir: process.env.TWIN_DIR || resolve(__dirname, '..', 'data', 'twins'),
  twinMaxMb: num(process.env.TWIN_MAX_MB, 60),
  localGenUrl: (process.env.TWIN_GEN_URL || 'http://localhost:8100').replace(/\/$/, ''),
  meshyApiKey: process.env.MESHY_API_KEY || null,
  meshyBaseUrl: process.env.MESHY_BASE_URL || 'https://api.meshy.ai',
  meshyAiModel: process.env.MESHY_AI_MODEL || 'latest',
  meshyTextureModel: process.env.MESHY_TEXTURE_MODEL || 'meshy-6-lite',
};
