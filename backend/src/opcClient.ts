/**
 * OPC UA client for one machine.
 *
 * Subscribes to the four sensor nodes (plus Mode/SpeedFactor), merges the
 * four values that share a source-timestamp second into one row, and emits
 *   'reading' (LiveReading)  - once per merged row
 *   'status'  (OpcStatus)    - on connect/disconnect and mode/speed changes
 *
 * Reconnects forever (maxRetry: -1); node-opcua restores the session and
 * subscription on its own after a reconnect.
 */
import { EventEmitter } from 'node:events';
import {
  AttributeIds,
  ClientMonitoredItem,
  ClientSession,
  ClientSubscription,
  DataType,
  DataValue,
  MessageSecurityMode,
  OPCUAClient,
  SecurityPolicy,
  StatusCode,
  TimestampsToReturn,
} from 'node-opcua';
import type { LiveReading, OpcStatus } from './types';

const SENSORS = ['temperature', 'vibration', 'current', 'rpm'] as const;
type Sensor = (typeof SENSORS)[number];
const BROWSE_NAME: Record<Sensor, string> = {
  temperature: 'Temperature',
  vibration: 'Vibration',
  current: 'Current',
  rpm: 'RPM',
};

/** A bucket that hasn't collected all four values within this window is flushed with forward-filled gaps. */
const BUCKET_TIMEOUT_MS = 2500;

interface Bucket {
  sec: number;
  values: Partial<Record<Sensor, number | null>>;
  quality: number;
  firstSeen: number;
}

/** OPC UA StatusCode -> 0 good, 1 uncertain, 2 bad (top two bits of the code). */
function severity(sc: StatusCode | undefined): number {
  if (!sc) return 0;
  const s = (sc.value >>> 30) & 0x3;
  return s === 0 ? 0 : s === 1 ? 1 : 2;
}

export class OpcMachineClient extends EventEmitter {
  private client: OPCUAClient;
  private session: ClientSession | null = null;
  private subscription: ClientSubscription | null = null;
  private buckets = new Map<number, Bucket>();
  private lastKnown: Partial<Record<Sensor, number | null>> = {};
  private flushTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private status: OpcStatus;

  constructor(
    private readonly endpoint: string,
    private readonly machinePrefix: string,
    private readonly machineId: number,
  ) {
    super();
    this.status = { connected: false, endpoint, mode: null, speedFactor: null, wear: null, lastReadingAt: null };
    this.client = OPCUAClient.create({
      applicationName: 'PredictTwinBackend',
      endpointMustExist: false,
      securityMode: MessageSecurityMode.None,
      securityPolicy: SecurityPolicy.None,
      keepSessionAlive: true,
      connectionStrategy: { maxRetry: -1, initialDelay: 1000, maxDelay: 10_000 },
    });

    this.client.on('backoff', (retry: number, delay: number) =>
      console.warn(`[opc] cannot reach ${endpoint} (attempt ${retry + 1}), retrying in ${delay}ms`),
    );
    this.client.on('connection_lost', () => {
      console.warn('[opc] connection lost - reconnecting');
      this.setStatus({ connected: false });
    });
    this.client.on('connection_reestablished', () => {
      console.log('[opc] connection re-established');
      this.setStatus({ connected: true });
    });
  }

  node(name: string): string {
    return `ns=1;s=${this.machinePrefix}.${name}`;
  }

  getStatus(): OpcStatus {
    return { ...this.status };
  }

  async start(): Promise<void> {
    await this.client.connect(this.endpoint); // retries forever until the server is up
    this.session = await this.client.createSession();
    this.session.on('session_closed', () => this.setStatus({ connected: false }));
    console.log(`[opc] session open on ${this.endpoint}`);

    this.subscription = ClientSubscription.create(this.session, {
      requestedPublishingInterval: 1000,
      requestedLifetimeCount: 600,
      requestedMaxKeepAliveCount: 10,
      maxNotificationsPerPublish: 100,
      publishingEnabled: true,
      priority: 10,
    });

    const monitor = (browseName: string, samplingInterval: number, onChange: (dv: DataValue) => void) => {
      const item = ClientMonitoredItem.create(
        this.subscription!,
        { nodeId: this.node(browseName), attributeId: AttributeIds.Value },
        { samplingInterval, discardOldest: true, queueSize: 10 },
        TimestampsToReturn.Both,
      );
      item.on('changed', onChange);
      item.on('err', (msg: string) => console.error(`[opc] monitored item ${browseName}: ${msg}`));
    };

    for (const s of SENSORS) monitor(BROWSE_NAME[s], 1000, (dv) => this.onSensor(s, dv));
    monitor('Mode', 500, (dv) => this.setStatus({ mode: dv.value?.value ?? null }));
    monitor('SpeedFactor', 500, (dv) => this.setStatus({ speedFactor: dv.value?.value ?? null }));
    // Ground truth is optional: a real machine (or older simulator) won't have it.
    monitor('Sim.Wear', 500, (dv) => {
      this.status.wear = severity(dv.statusCode) === 0 ? (dv.value?.value ?? null) : null;
    });

    this.flushTimer = setInterval(() => this.flushStale(), 500);
    this.setStatus({ connected: true });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.flushTimer) clearInterval(this.flushTimer);
    try {
      await this.subscription?.terminate();
      await this.session?.close();
    } finally {
      await this.client.disconnect();
    }
  }

  // ---- writes (used by the REST control routes) ----------------------------

  private requireSession(): ClientSession {
    if (!this.session || !this.status.connected) throw new OpcUnavailableError();
    return this.session;
  }

  async setMode(mode: string): Promise<void> {
    const sc = await this.requireSession().write({
      nodeId: this.node('Mode'),
      attributeId: AttributeIds.Value,
      value: { value: { dataType: DataType.String, value: mode } },
    });
    if (severity(sc) !== 0) throw new Error(`write Mode failed: ${sc.toString()}`);
  }

  async setSpeedFactor(speedFactor: number): Promise<void> {
    const sc = await this.requireSession().write({
      nodeId: this.node('SpeedFactor'),
      attributeId: AttributeIds.Value,
      value: { value: { dataType: DataType.Double, value: speedFactor } },
    });
    if (severity(sc) !== 0) throw new Error(`write SpeedFactor failed: ${sc.toString()}`);
  }

  async reset(): Promise<void> {
    const res = await this.requireSession().call({
      objectId: `ns=1;s=${this.machinePrefix}`,
      methodId: this.node('Reset'),
      inputArguments: [],
    });
    if (severity(res.statusCode) !== 0) throw new Error(`Reset failed: ${res.statusCode.toString()}`);
  }

  // ---- merging ---------------------------------------------------------------

  private onSensor(sensor: Sensor, dv: DataValue): void {
    if (this.stopped) return;
    const ts = dv.sourceTimestamp ?? dv.serverTimestamp ?? new Date();
    const sec = Math.floor(ts.getTime() / 1000);
    let b = this.buckets.get(sec);
    if (!b) {
      b = { sec, values: {}, quality: 0, firstSeen: Date.now() };
      this.buckets.set(sec, b);
    }
    const v = dv.value?.value;
    b.values[sensor] = typeof v === 'number' && Number.isFinite(v) ? v : null;
    b.quality = Math.max(b.quality, severity(dv.statusCode));
    if (SENSORS.every((s) => s in b!.values)) this.emitBucket(b);
  }

  private flushStale(): void {
    const now = Date.now();
    const stale = [...this.buckets.values()]
      .filter((b) => now - b.firstSeen > BUCKET_TIMEOUT_MS)
      .sort((a, b) => a.sec - b.sec);
    for (const b of stale) {
      for (const s of SENSORS) {
        if (!(s in b.values)) {
          b.values[s] = this.lastKnown[s] ?? null;
          b.quality = Math.max(b.quality, 1); // forward-filled -> uncertain
        }
      }
      this.emitBucket(b);
    }
  }

  private emitBucket(b: Bucket): void {
    this.buckets.delete(b.sec);
    for (const s of SENSORS) if (b.values[s] != null) this.lastKnown[s] = b.values[s];
    const reading: LiveReading = {
      machineId: this.machineId,
      ts: new Date(b.sec * 1000).toISOString(),
      temperature: b.values.temperature ?? null,
      vibration: b.values.vibration ?? null,
      current: b.values.current ?? null,
      rpm: b.values.rpm ?? null,
      quality: b.quality,
      simMode: this.status.mode,
      simWear: this.status.wear,
    };
    this.status.lastReadingAt = reading.ts;
    this.emit('reading', reading);
  }

  private setStatus(patch: Partial<OpcStatus>): void {
    const next = { ...this.status, ...patch };
    const changed =
      next.connected !== this.status.connected ||
      next.mode !== this.status.mode ||
      next.speedFactor !== this.status.speedFactor;
    this.status = next;
    if (changed) this.emit('status', this.getStatus());
  }
}

export class OpcUnavailableError extends Error {
  constructor() {
    super('OPC UA server not connected');
  }
}
