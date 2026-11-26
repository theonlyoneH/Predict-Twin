// Mirrors backend/src/types.ts
export interface LiveReading {
  machineId: number;
  ts: string;
  temperature: number | null;
  vibration: number | null;
  current: number | null;
  rpm: number | null;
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
}

export type SensorKey = 'temperature' | 'vibration' | 'current' | 'rpm';

export interface SensorMeta {
  key: SensorKey;
  label: string;
  unit: string;
  digits: number;
}

export const SENSORS: SensorMeta[] = [
  { key: 'temperature', label: 'Temperature', unit: '°C', digits: 1 },
  { key: 'vibration', label: 'Vibration', unit: 'mm/s', digits: 2 },
  { key: 'current', label: 'Current', unit: 'A', digits: 2 },
  { key: 'rpm', label: 'Speed', unit: 'rpm', digits: 0 },
];

/** Plant alarm limit for one sensor, served by GET /api/config/limits. */
export interface SensorLimit {
  op: '>' | '<';
  value: number;
  note: string;
}
export type Limits = Partial<Record<SensorKey, SensorLimit>>;

/** Phase-1 values, used only until /api/config/limits has loaded. */
export const FALLBACK_LIMITS: Limits = {
  temperature: { op: '>', value: 75, note: 'alarm 75 °C' },
  vibration: { op: '>', value: 7.1, note: 'ISO 10816 7.1' },
  current: { op: '>', value: 15, note: 'alarm 15 A' },
  rpm: { op: '<', value: 1445, note: 'alarm 1445 rpm' },
};
