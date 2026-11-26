import 'dotenv/config';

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
};
