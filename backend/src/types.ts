/** One merged row: all four sensors of one machine for one second. Same shape over REST and WebSocket. */
export interface LiveReading {
  machineId: number;
  ts: string; // ISO-8601
  temperature: number | null;
  vibration: number | null;
  current: number | null;
  rpm: number | null;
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
  /** false when the machine's nodes are missing on the OPC UA server. */
  available: boolean;
  connected: boolean;
  endpoint: string;
  mode: string | null;
  speedFactor: number | null;
  /** Simulation ground truth (Mx.Sim.Wear). */
  wear: number | null;
  lastReadingAt: string | null;
  scorer: ScorerState;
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
