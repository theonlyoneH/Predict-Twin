/**
 * OPC UA client for every enabled machine on one server.
 *
 * One session and one subscription carry the monitored items of all machines.
 * Sensor updates go through the pure Merger (keyed by machine + second), and
 * the client emits
 *   'reading' (LiveReading)    - once per merged row
 *   'status'  (MachineStatus)  - when a machine's mode/speed/availability or
 *                                the global connection state changes
 *
 * Reconnects forever (maxRetry: -1); node-opcua restores the session and
 * subscription on its own after a reconnect. A machine whose nodes are missing
 * on the server is logged once and marked available = false; it never
 * crashes the client.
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
import { Merger, SENSORS, type MergedRow, type Sensor } from './merge';
import type { LiveReading, MachineStatus, ScorerState } from './types';

const BROWSE_NAME: Record<Sensor, string> = {
  temperature: 'Temperature',
  vibration: 'Vibration',
  current: 'Current',
  rpm: 'RPM',
};

export interface FleetMachine {
  id: number;
  name: string;
  /** OPC UA browse prefix, e.g. "M1" -> ns=1;s=M1.Temperature */
  opcPrefix: string;
}

/** OPC UA StatusCode -> 0 good, 1 uncertain, 2 bad (top two bits of the code). */
export function severity(sc: StatusCode | undefined): number {
  if (!sc) return 0;
  const s = (sc.value >>> 30) & 0x3;
  return s === 0 ? 0 : s === 1 ? 1 : 2;
}

interface MachineState {
  machine: FleetMachine;
  available: boolean;
  mode: string | null;
  speedFactor: number | null;
  wear: number | null;
  lastReadingAt: string | null;
}

export class OpcFleetClient extends EventEmitter {
  private client: OPCUAClient;
  private session: ClientSession | null = null;
  private subscription: ClientSubscription | null = null;
  private merger = new Merger();
  private flushTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private connected = false;
  private scorer: ScorerState = 'unknown';
  private machines = new Map<number, MachineState>();

  constructor(
    private readonly endpoint: string,
    machines: FleetMachine[],
  ) {
    super();
    for (const m of machines) {
      this.machines.set(m.id, { machine: m, available: true, mode: null, speedFactor: null, wear: null, lastReadingAt: null });
    }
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
      this.setConnected(false);
    });
    this.client.on('connection_reestablished', () => {
      console.log('[opc] connection re-established');
      this.setConnected(true);
    });
  }

  // ---- status ----------------------------------------------------------------

  machineIds(): number[] {
    return [...this.machines.keys()];
  }

  has(machineId: number): boolean {
    return this.machines.has(machineId);
  }

  isConnected(): boolean {
    return this.connected;
  }

  getEndpoint(): string {
    return this.endpoint;
  }

  getStatus(machineId: number): MachineStatus | null {
    const s = this.machines.get(machineId);
    if (!s) return null;
    return {
      machineId,
      name: s.machine.name,
      available: s.available,
      connected: this.connected,
      endpoint: this.endpoint,
      mode: s.mode,
      speedFactor: s.speedFactor,
      wear: s.wear,
      lastReadingAt: s.lastReadingAt,
      scorer: this.scorer,
    };
  }

  allStatuses(): MachineStatus[] {
    return this.machineIds().map((id) => this.getStatus(id)!);
  }

  /** Scorer health is owned by the scoring worker; repeated in every machine status. */
  setScorerState(state: ScorerState): void {
    if (state === this.scorer) return;
    this.scorer = state;
    for (const id of this.machineIds()) this.emitStatus(id);
  }

  // ---- lifecycle ---------------------------------------------------------------

  private node(m: FleetMachine, name: string): string {
    return `ns=1;s=${m.opcPrefix}.${name}`;
  }

  async start(): Promise<void> {
    await this.client.connect(this.endpoint); // retries forever until the server is up
    this.session = await this.client.createSession();
    this.session.on('session_closed', () => this.setConnected(false));
    console.log(`[opc] session open on ${this.endpoint}`);

    // Find machines whose nodes don't exist (e.g. in the DB but not in machines.json).
    const states = [...this.machines.values()];
    const probes = await this.session.read(
      states.map((s) => ({ nodeId: this.node(s.machine, 'Mode'), attributeId: AttributeIds.Value })),
    );
    probes.forEach((dv, i) => {
      const ok = severity(dv.statusCode) === 0;
      states[i].available = ok;
      if (!ok) console.warn(`[opc] machine ${states[i].machine.name}: nodes not found on server (${dv.statusCode.name}), marked unavailable`);
    });

    this.subscription = ClientSubscription.create(this.session, {
      requestedPublishingInterval: 1000,
      requestedLifetimeCount: 600,
      requestedMaxKeepAliveCount: 10,
      maxNotificationsPerPublish: 1000,
      publishingEnabled: true,
      priority: 10,
    });

    for (const s of states) {
      if (!s.available) continue;
      const m = s.machine;
      const monitor = (browseName: string, samplingInterval: number, onChange: (dv: DataValue) => void) => {
        const item = ClientMonitoredItem.create(
          this.subscription!,
          { nodeId: this.node(m, browseName), attributeId: AttributeIds.Value },
          { samplingInterval, discardOldest: true, queueSize: 10 },
          TimestampsToReturn.Both,
        );
        item.on('changed', onChange);
        item.on('err', (msg: string) => console.error(`[opc] ${m.name}.${browseName}: ${msg}`));
      };
      for (const sensor of SENSORS) monitor(BROWSE_NAME[sensor], 1000, (dv) => this.onSensor(m.id, sensor, dv));
      monitor('Mode', 500, (dv) => this.patch(m.id, { mode: dv.value?.value ?? null }));
      monitor('SpeedFactor', 500, (dv) => this.patch(m.id, { speedFactor: dv.value?.value ?? null }));
      // Ground truth is optional: a real machine (or older simulator) won't have it.
      monitor('Sim.Wear', 500, (dv) => {
        const prev = s.wear;
        s.wear = severity(dv.statusCode) === 0 ? (dv.value?.value ?? null) : null;
        // Wear jumping back to 0 means the part was replaced, also when Reset() was
        // called from outside this backend (e.g. UaExpert).
        if (prev != null && prev > 0 && s.wear === 0) this.emit('reset', m.id);
      });
    }

    this.flushTimer = setInterval(() => {
      for (const row of this.merger.flushStale()) this.emitRow(row);
    }, 500);
    this.setConnected(true);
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

  private requireMachine(machineId: number): { session: ClientSession; m: FleetMachine } {
    const s = this.machines.get(machineId);
    if (!s) throw new OpcUnavailableError('machine has no OPC UA connection configured');
    if (!this.session || !this.connected) throw new OpcUnavailableError();
    if (!s.available) throw new OpcUnavailableError(`machine ${s.machine.name} is not available on the OPC UA server`);
    return { session: this.session, m: s.machine };
  }

  async setMode(machineId: number, mode: string): Promise<void> {
    const { session, m } = this.requireMachine(machineId);
    const sc = await session.write({
      nodeId: this.node(m, 'Mode'),
      attributeId: AttributeIds.Value,
      value: { value: { dataType: DataType.String, value: mode } },
    });
    if (severity(sc) !== 0) throw new Error(`write ${m.name}.Mode failed: ${sc.toString()}`);
  }

  async setSpeedFactor(machineId: number, speedFactor: number): Promise<void> {
    const { session, m } = this.requireMachine(machineId);
    const sc = await session.write({
      nodeId: this.node(m, 'SpeedFactor'),
      attributeId: AttributeIds.Value,
      value: { value: { dataType: DataType.Double, value: speedFactor } },
    });
    if (severity(sc) !== 0) throw new Error(`write ${m.name}.SpeedFactor failed: ${sc.toString()}`);
  }

  async reset(machineId: number): Promise<void> {
    const { session, m } = this.requireMachine(machineId);
    const res = await session.call({
      objectId: `ns=1;s=${m.opcPrefix}`,
      methodId: this.node(m, 'Reset'),
      inputArguments: [],
    });
    if (severity(res.statusCode) !== 0) throw new Error(`${m.name}.Reset failed: ${res.statusCode.toString()}`);
    this.emit('reset', machineId);
  }

  // ---- merging ---------------------------------------------------------------

  private onSensor(machineId: number, sensor: Sensor, dv: DataValue): void {
    if (this.stopped) return;
    const ts = dv.sourceTimestamp ?? dv.serverTimestamp ?? new Date();
    const row = this.merger.push(machineId, sensor, dv.value?.value, severity(dv.statusCode), ts);
    if (row) this.emitRow(row);
  }

  private emitRow(row: MergedRow): void {
    const s = this.machines.get(row.machineId);
    if (!s) return;
    const reading: LiveReading = {
      machineId: row.machineId,
      ts: new Date(row.sec * 1000).toISOString(),
      ...row.values,
      quality: row.quality,
      simMode: s.mode,
      simWear: s.wear,
    };
    s.lastReadingAt = reading.ts;
    this.emit('reading', reading);
  }

  private patch(machineId: number, p: Partial<Pick<MachineState, 'mode' | 'speedFactor'>>): void {
    const s = this.machines.get(machineId);
    if (!s) return;
    const changed = (p.mode !== undefined && p.mode !== s.mode) || (p.speedFactor !== undefined && p.speedFactor !== s.speedFactor);
    Object.assign(s, p);
    if (changed) this.emitStatus(machineId);
  }

  private setConnected(connected: boolean): void {
    if (connected === this.connected) return;
    this.connected = connected;
    for (const id of this.machineIds()) this.emitStatus(id);
  }

  private emitStatus(machineId: number): void {
    const st = this.getStatus(machineId);
    if (st) this.emit('status', st);
  }
}

export class OpcUnavailableError extends Error {
  constructor(message = 'OPC UA server not connected') {
    super(message);
  }
}
