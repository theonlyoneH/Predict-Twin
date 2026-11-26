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

export interface OpcStatus {
  connected: boolean;
  endpoint: string;
  mode: string | null;
  speedFactor: number | null;
  wear: number | null;
  lastReadingAt: string | null;
}

export type WsMessage = { type: 'reading'; data: LiveReading } | { type: 'status'; data: OpcStatus };

export type SensorKey = 'temperature' | 'vibration' | 'current' | 'rpm';

export interface SensorMeta {
  key: SensorKey;
  label: string;
  unit: string;
  digits: number;
  /** Fixed engineering alarm limit, shown as a reference line. */
  alarm: { op: '>' | '<'; value: number; note: string };
}

export const SENSORS: SensorMeta[] = [
  { key: 'temperature', label: 'Temperature', unit: '°C', digits: 1, alarm: { op: '>', value: 75, note: 'alarm 75 °C' } },
  { key: 'vibration', label: 'Vibration', unit: 'mm/s', digits: 2, alarm: { op: '>', value: 7.1, note: 'ISO 10816 7.1' } },
  { key: 'current', label: 'Current', unit: 'A', digits: 2, alarm: { op: '>', value: 15, note: 'alarm 15 A' } },
  { key: 'rpm', label: 'Speed', unit: 'rpm', digits: 0, alarm: { op: '<', value: 1445, note: 'alarm 1445 rpm' } },
];
