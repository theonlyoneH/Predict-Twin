// Mirrors backend/src/types.ts
export interface LiveReading {
  machineId: number;
  ts: string;
  /** Every sensor of the machine by key. */
  values: Record<string, number | null>;
  /** Pump sensors are also spread at the top level (Phase 2 shape). */
  temperature?: number | null;
  vibration?: number | null;
  current?: number | null;
  rpm?: number | null;
  quality: number;
  simMode: string | null;
  simWear: number | null;
}

export type ScorerState = 'up' | 'down' | 'unknown';

export interface MachineStatus {
  machineId: number;
  name: string;
  available: boolean;
  connected: boolean;
  endpoint: string;
  connectionKind: ConnectionKind | null;
  connectionName: string | null;
  profile: string;
  simulated: boolean;
  modelStatus: string;
  modelVersion: string | null;
  knobs: Record<string, unknown>;
  mode: string | null;
  speedFactor: number | null;
  wear: number | null;
  lastReadingAt: string | null;
  scorer: ScorerState;
}

export interface HealthResult {
  machineId: number;
  ts: string;
  anomalyScore: number | null;
  ifHealth: number | null;
  earlyWarning: boolean | null;
  mdScore: number | null;
  healthPct: number | null;
  failureRisk: number | null;
  contributions: Record<string, number> | null;
  deviationSigma: Record<string, number> | null;
  ttfRealS: number | null;
  /** Remaining-useful-life band: P10 / P90 in real seconds. */
  rulLowS?: number | null;
  rulHighS?: number | null;
  /** Where the RUL came from: the 10-minute long-term history (real speed) or the 5-minute window (fast simulator). */
  rulSource?: 'history' | 'window' | null;
  modelVersion: string | null;
}

export type AlertSeverity = 'info' | 'warning' | 'critical';
export type AlertStatus = 'active' | 'acknowledged' | 'resolved';

export interface Alert {
  id: number;
  machineId: number;
  ruleId: string;
  severity: AlertSeverity;
  status: AlertStatus;
  source: 'ai' | 'threshold' | 'system';
  message: string;
  value: number | null;
  threshold: number | null;
  raisedAt: string;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  resolvedAt: string | null;
  resolvedReason: string | null;
}

export type WsMessage =
  | { type: 'reading'; machineId: number; data: LiveReading }
  | { type: 'status'; machineId: number; data: MachineStatus }
  | ({ type: 'health'; machineId: number } & HealthResult)
  | { type: 'alert'; machineId: number; event: 'raised' | 'acknowledged' | 'resolved'; alert: Alert };

export interface FleetMachine {
  id: number;
  name: string;
  location: string | null;
  available: boolean;
  mode: string | null;
  speedFactor: number | null;
  wear: number | null;
  latestReading: LiveReading | null;
  latestHealth: HealthResult | null;
  activeAlerts: number;
  highestSeverity: AlertSeverity | null;
  profile: string | null;
  simulated: boolean;
  connectionKind: ConnectionKind | null;
  modelStatus: string;
  sensors: SensorMeta[];
  twin: string;
  twinSpec: TwinSpec | null;
}

export type SensorKey = 'temperature' | 'vibration' | 'current' | 'rpm';

export interface SensorMeta {
  key: string;
  label: string;
  unit: string;
  digits: number;
  kind?: 'analog' | 'flag';
  limitOp?: '>' | '<' | null;
  limitValue?: number | null;
}

export const SENSORS: SensorMeta[] = [
  { key: 'temperature', label: 'Temperature', unit: '°C', digits: 1 },
  { key: 'vibration', label: 'Vibration', unit: 'mm/s', digits: 2 },
  { key: 'current', label: 'Current', unit: 'A', digits: 2 },
  { key: 'rpm', label: 'Speed', unit: 'rpm', digits: 0 },
];

/** Plant alarm limit for one sensor, from GET /api/config/limits (same file the alert engine uses). */
export interface SensorLimit {
  op: '>' | '<';
  value: number;
  clear: number;
  unit: string;
  note: string;
}
export type Limits = Partial<Record<SensorKey, SensorLimit>>;

export interface LimitsConfig {
  sensors: Record<SensorKey, SensorLimit>;
  ai: { healthLow: number; healthLowClear: number; healthCritical: number; healthCriticalClear: number; riskHigh: number; riskHighClear: number };
}

/** One downsampled health bucket (GET /health?bucket=). */
/** One 10-minute point of the long-term health history (GET /health/history). */
export interface HealthHistoryPoint {
  /** Start of the 10-minute bucket. */
  ts: string;
  /** Mean health in the bucket. */
  healthPct: number;
  /** Worst health in the bucket. */
  healthMin: number;
  /** Scores in the bucket. */
  n: number;
}

export type UserRole = 'viewer' | 'operator' | 'admin';

/** A login account (GET /api/users). `env` users are defined in .env and cannot be changed in the app. */
export interface ManagedUser {
  id: number;
  name: string;
  role: UserRole;
  source: 'env' | 'db';
  createdAt: string;
  updatedAt: string;
}

export interface HealthBucket {
  ts: string;
  healthPct: number | null;
  healthMin: number | null;
  failureRisk: number | null;
  earlyWarning: boolean | null;
  ifHealth: number | null;
}

/** Health bands used everywhere: colour + icon + label, never colour alone. */
export type Band = 'good' | 'warning' | 'critical';
export function healthBand(h: number | null | undefined): Band | null {
  if (h == null) return null;
  return h >= 80 ? 'good' : h >= 40 ? 'warning' : 'critical';
}
export const BAND_LABEL: Record<Band, { icon: string; label: string }> = {
  good: { icon: '✓', label: 'Healthy' },
  warning: { icon: '▲', label: 'Degraded' },
  critical: { icon: '✕', label: 'Critical' },
};

export interface TimelineEvent {
  ts: string;
  kind: 'reset' | 'mode' | 'speed' | 'connection_lost' | 'connection_restored' | 'alert_raised' | 'alert_acknowledged' | 'alert_resolved';
  title: string;
  detail: Record<string, unknown> | null;
  severity?: AlertSeverity;
  alertId?: number;
}

// ---- configurable machines --------------------------------------------------------------

export type ConnectionKind = 'opcua' | 'modbus' | 'iotcore';

export interface Connection {
  id: number;
  name: string;
  kind: ConnectionKind;
  config: Record<string, unknown>;
  enabled: boolean;
  address?: string;
  machines?: number;
}

export interface SensorConfig {
  key: string;
  label: string;
  unit: string;
  digits: number;
  kind: 'analog' | 'flag';
  address: Record<string, unknown>;
  modelFeature: boolean;
  limitOp: '>' | '<' | null;
  limitValue: number | null;
  limitClear: number | null;
  twinPart: string | null;
  sort: number;
}

export interface MachineConfig {
  id: number;
  name: string;
  location: string | null;
  description: string | null;
  profile: string;
  twin: string;
  twinSpec: TwinSpec | null;
  enabled: boolean;
  simulated: boolean;
  opcPrefix: string | null;
  connectionId: number | null;
  sensors: SensorConfig[];
  live?: MachineStatus | null;
}

export interface Profile {
  id: string;
  name: string;
  description: string;
  connectionKind: ConnectionKind | null;
  twin: string;
  simulatable: boolean;
  addressHelp?: string;
  defaultEndpoint?: string;
  defaultPrefix?: string;
  defaultConnection?: Record<string, unknown>;
  model: { features: string[]; pretrained?: string; baselineMinutes?: number; baselineHelp?: string };
  sensors: (Partial<SensorConfig> & { key: string; label: string; address: Record<string, unknown> })[];
}

export interface ModelInfo {
  status: string;
  version: string | null;
  features: string[];
  pretrained: string | null;
  baseline: { rows: number; neededRows: number; minutes: number; since: string | null };
  help: string | null;
}

export interface BrowseNode {
  nodeId: string;
  browseName: string;
  displayName: string;
  nodeClass: 'Object' | 'Variable' | 'Method' | 'Other';
  dataType?: string;
  value?: unknown;
}

/** Limit of a configured sensor in the shape the charts/cards use. */
export function sensorLimit(s: SensorConfig): SensorLimit | undefined {
  if (!s.limitOp || s.limitValue == null) return undefined;
  return {
    op: s.limitOp,
    value: s.limitValue,
    clear: s.limitClear ?? s.limitValue,
    unit: s.unit,
    note: s.kind === 'flag' ? 'set = alarm' : `limit ${s.limitOp} ${s.limitValue} ${s.unit}`.trim(),
  };
}

// ---- generated digital twins (backend/src/twin) ----

export type TwinPartKind = 'thermal' | 'rotating' | 'electrical' | 'fluid' | 'controller' | 'measurement' | 'environment' | 'generic';

export interface TwinPartSpec {
  id: string;
  name: string;
  kind: TwinPartKind;
  what: string;
  sensors: string[];
  anchor?: [number, number, number] | null;
  nodes?: string[];
}

export interface TwinSpec {
  version: 1;
  parts_mode: 'auto' | 'custom';
  parts: TwinPartSpec[];
  model: { file: string; source: string; label: string; bytes: number; createdAt: string; thumb?: string | null } | null;
  updatedAt: string;
}

export interface TwinJob {
  state: 'running' | 'done' | 'failed';
  generator: string;
  label: string;
  progress: number;
  message: string;
  startedAt: string;
  finishedAt?: string;
}

export interface TwinInfo {
  twin: string;
  builtin: string | null;
  spec: TwinSpec | null;
  job: TwinJob | null;
  generators: { meshy: boolean; local: { gpu: string | null; busy: boolean; inputs: string[] } | null };
}

// ---- storage and data retention (admin, R1 API: GET /api/system/storage, POST /api/system/retention/run) ----

export type RetentionTable = 'readings' | 'health_scores' | 'health_history';

export interface StorageTable {
  table: string;
  /** Table + indexes. */
  bytes: number;
  /** Postgres estimate. */
  rowsEstimate: number;
  oldest: string | null;
  newest: string | null;
  /** null = not managed by retention (always kept), 0 = kept forever, N = N days. */
  keepDays: number | null;
}

export interface RetentionRun {
  id: number;
  startedAt: string;
  /** null = still running. */
  finishedAt: string | null;
  trigger: 'schedule' | 'manual';
  rawCutoff: string | null;
  historyCutoff: string | null;
  deleted: Partial<Record<RetentionTable, number>>;
  /** A failed run still answers 200 with this set. */
  error: string | null;
  requestedBy: string | null;
}

export interface StorageReport {
  databaseBytes: number;
  tables: StorageTable[];
  retention: {
    /** false = both settings 0: all data is kept. */
    enabled: boolean;
    /** readings + health_scores, 0 = forever. */
    rawDays: number;
    /** health_history, 0 = forever. */
    historyDays: number;
    /** Scheduled run every … ms; 0 = manual only. */
    intervalMs: number;
    batchSize: number;
    running: boolean;
    nextRunAt: string | null;
  };
  lastRun: RetentionRun | null;
}
