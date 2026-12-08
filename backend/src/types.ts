/**
 * One merged row: every sensor of one machine for one second. Same shape over REST and WebSocket.
 * `values` holds all sensors by key; the values are also spread at the top level so Phase 2
 * clients reading `reading.temperature` keep working.
 */
export interface LiveReading {
  machineId: number;
  ts: string; // ISO-8601
  values: Record<string, number | null>;
  [key: string]: unknown;
  /** 0 good, 1 uncertain (incl. forward-filled), 2 bad */
  quality: number;
  simMode: string | null;
  simWear: number | null;
}

export type ScorerState = 'up' | 'down' | 'unknown';

/**
 * Live status of one machine. `connected`/`endpoint`/`scorer` are global
 * (one OPC session, one scorer) but repeated here so a client only needs
 * the status of the machine it shows. Superset of the phase-1 OpcStatus.
 */
export interface MachineStatus {
  machineId: number;
  name: string;
  /** false when the machine's nodes / registers / ports cannot be read. */
  available: boolean;
  connected: boolean;
  endpoint: string;
  connectionKind: 'opcua' | 'modbus' | 'iotcore' | null;
  connectionName: string | null;
  profile: string;
  simulated: boolean;
  mode: string | null;
  speedFactor: number | null;
  /** Simulation ground truth (Mx.Sim.Wear). */
  wear: number | null;
  lastReadingAt: string | null;
  scorer: ScorerState;
  /** 'ready' | 'untrained' | 'unknown' (from the scorer's last answer for this machine). */
  modelStatus: string;
  modelVersion: string | null;
  /** Current values of a simulated machine's knobs (e.g. simulated Pi: fanOk, targetLoad, underVoltage). */
  knobs: Record<string, unknown>;
}

/** One row of live model output, as stored in health_scores and pushed over WS. */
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
  /** Remaining-useful-life band (P10 / P90, real seconds) around ttfRealS. */
  rulLowS?: number | null;
  rulHighS?: number | null;
  /** 'history' (long 10-minute history, real speed) | 'window' (scoring window, fast simulator) | null. */
  rulSource?: 'history' | 'window' | null;
  modelVersion: string | null;
}

export type AlertSeverity = 'info' | 'warning' | 'critical';
export type AlertStatus = 'active' | 'acknowledged' | 'resolved';
export type AlertSource = 'ai' | 'threshold' | 'system';

export interface AlertDto {
  id: number;
  machineId: number;
  ruleId: string;
  severity: AlertSeverity;
  status: AlertStatus;
  source: AlertSource;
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
  | { type: 'alert'; machineId: number; event: 'raised' | 'acknowledged' | 'resolved'; alert: AlertDto };
