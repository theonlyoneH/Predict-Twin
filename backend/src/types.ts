/** One merged row: all four sensors for one second. Same shape over REST and WebSocket. */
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

export interface OpcStatus {
  connected: boolean;
  endpoint: string;
  mode: string | null;
  speedFactor: number | null;
  /** Simulation ground truth (M1.Sim.Wear). */
  wear: number | null;
  lastReadingAt: string | null;
}

export type WsMessage =
  | { type: 'reading'; data: LiveReading }
  | { type: 'status'; data: OpcStatus };
