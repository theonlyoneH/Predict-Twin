/**
 * Runs every enabled machine on its connection: one driver per connection
 * (OPC UA / Modbus TCP / ifm IoT Core), one Merger for all, per-machine status.
 * `reload()` re-reads the DB and reconfigures drivers live (add / edit / delete
 * machines without restarting the backend).
 *
 * Events: 'reading' (LiveReading), 'status' (MachineStatus), 'reset' (machineId), 'config' ()
 */
import { EventEmitter } from 'node:events';
import { Merger, type MergedRow } from '../merge';
import type { LiveReading, MachineStatus, ScorerState } from '../types';
import { DeviceUnavailableError, OpcUaDriver, probeOpcUa, type BrowseNode } from './opcua';
import { IoTCoreDriver, ModbusDriver } from './polling';
import { listConnections, listMachineConfigs } from './store';
import type { ConnectionConfig, MachineConfig, Sample } from './types';

type Driver = OpcUaDriver | ModbusDriver | IoTCoreDriver;

interface MachineState {
  available: boolean;
  mode: string | null;
  speedFactor: number | null;
  wear: number | null;
  lastReadingAt: string | null;
  knobs: Record<string, unknown>;
}

export { DeviceUnavailableError };

export class FleetManager extends EventEmitter {
  private connections = new Map<number, ConnectionConfig>();
  private drivers = new Map<number, { driver: Driver; signature: string }>();
  private machines = new Map<number, MachineConfig>();
  private state = new Map<number, MachineState>();
  private merger = new Merger((id) => this.machines.get(id)?.sensors.map((s) => s.key) ?? []);
  private flushTimer: NodeJS.Timeout | null = null;
  private scorer: ScorerState = 'unknown';
  private modelInfo = new Map<number, { status: string; version: string | null }>();

  async start(): Promise<void> {
    await this.reload();
    this.flushTimer = setInterval(() => {
      for (const row of this.merger.flushStale()) this.emitRow(row);
    }, 500);
  }

  async stop(): Promise<void> {
    if (this.flushTimer) clearInterval(this.flushTimer);
    await Promise.all([...this.drivers.values()].map(({ driver }) => driver.stop().catch(() => undefined)));
  }

  /** Re-read connections + machines from the DB and reconfigure drivers. */
  async reload(): Promise<void> {
    const [conns, machines] = await Promise.all([listConnections(), listMachineConfigs({ enabledOnly: true })]);
    this.connections = new Map(conns.map((c) => [c.id, c]));

    const before = new Map(this.machines);
    this.machines = new Map(machines.map((m) => [m.id, m]));
    for (const [id, old] of before) {
      const now = this.machines.get(id);
      if (!now || JSON.stringify(now.sensors) !== JSON.stringify(old.sensors)) this.merger.clear(id);
      if (!now) this.state.delete(id);
    }
    for (const m of machines) if (!this.state.has(m.id)) this.state.set(m.id, { available: false, mode: null, speedFactor: null, wear: null, lastReadingAt: null, knobs: {} });

    // Start / reconfigure / stop drivers.
    const byConn = new Map<number, MachineConfig[]>();
    for (const m of machines) if (m.connectionId != null && m.sensors.length) byConn.set(m.connectionId, [...(byConn.get(m.connectionId) ?? []), m]);
    for (const [id, d] of this.drivers) {
      const c = this.connections.get(id);
      if (!c || !c.enabled || !byConn.has(id) || d.signature !== signature(c)) {
        this.drivers.delete(id);
        await d.driver.stop().catch(() => undefined);
      }
    }
    for (const [connId, ms] of byConn) {
      const c = this.connections.get(connId);
      if (!c || !c.enabled) continue;
      const existing = this.drivers.get(connId);
      if (existing) {
        await existing.driver.setMachines(ms).catch((e) => console.error(`[fleet] reconfigure ${c.name}:`, (e as Error).message));
      } else {
        const driver = this.createDriver(c);
        this.drivers.set(connId, { driver, signature: signature(c) });
        driver.start(ms).catch((e) => console.error(`[fleet] start ${c.name}:`, (e as Error).message));
      }
    }
    for (const id of this.machineIds()) this.emitStatus(id);
    this.emit('config');
  }

  private createDriver(c: ConnectionConfig): Driver {
    const d: Driver = c.kind === 'opcua' ? new OpcUaDriver(c.config.endpoint, c.config) : c.kind === 'modbus' ? new ModbusDriver(c.config) : new IoTCoreDriver(c.config);
    d.on('sample', (s: Sample) => {
      const row = this.merger.push(s.machineId, s.key, s.value, s.severity, s.ts);
      if (row) this.emitRow(row);
    });
    d.on('connected', () => {
      for (const m of this.machines.values()) if (m.connectionId === c.id) this.emitStatus(m.id);
    });
    d.on('available', (machineId: number, ok: boolean) => this.patch(machineId, { available: ok }));
    d.on('sim', (machineId: number, p: Partial<MachineState>) => this.patch(machineId, p));
    d.on('reset', (machineId: number) => this.emit('reset', machineId));
    d.on('knob', (machineId: number, key: string, value: unknown) => {
      const s = this.state.get(machineId);
      if (!s || s.knobs[key] === value) return;
      s.knobs = { ...s.knobs, [key]: value };
      this.emitStatus(machineId);
    });
    return d;
  }

  // ---- queries -------------------------------------------------------------------------

  machineIds(): number[] {
    return [...this.machines.keys()];
  }

  has(id: number): boolean {
    return this.machines.has(id);
  }

  getMachine(id: number): MachineConfig | undefined {
    return this.machines.get(id);
  }

  /** Sensor keys used by the model for a machine. */
  featuresFor(id: number): string[] {
    return this.machines.get(id)?.sensors.filter((s) => s.modelFeature && s.kind === 'analog').map((s) => s.key) ?? [];
  }

  private driverFor(id: number): Driver | undefined {
    const m = this.machines.get(id);
    return m?.connectionId != null ? this.drivers.get(m.connectionId)?.driver : undefined;
  }

  isConnected(): boolean {
    return [...this.drivers.values()].some((d) => d.driver.isConnected());
  }

  getStatus(id: number): MachineStatus | null {
    const m = this.machines.get(id);
    const s = this.state.get(id);
    if (!m || !s) return null;
    const conn = m.connectionId != null ? this.connections.get(m.connectionId) : undefined;
    const connected = !!this.driverFor(id)?.isConnected();
    const model = this.modelInfo.get(id);
    return {
      machineId: id,
      name: m.name,
      available: s.available,
      connected,
      endpoint: conn ? describe(conn) : '—',
      connectionKind: conn?.kind ?? null,
      connectionName: conn?.name ?? null,
      profile: m.profile,
      simulated: m.simulated,
      mode: s.mode,
      speedFactor: s.speedFactor,
      wear: s.wear,
      lastReadingAt: s.lastReadingAt,
      scorer: this.scorer,
      modelStatus: model?.status ?? 'unknown',
      modelVersion: model?.version ?? null,
      knobs: s.knobs,
    };
  }

  allStatuses(): MachineStatus[] {
    return this.machineIds().map((id) => this.getStatus(id)!);
  }

  setScorerState(state: ScorerState): void {
    if (state === this.scorer) return;
    this.scorer = state;
    for (const id of this.machineIds()) this.emitStatus(id);
  }

  setModelInfo(id: number, status: string, version: string | null): void {
    const prev = this.modelInfo.get(id);
    if (prev?.status === status && prev.version === version) return;
    this.modelInfo.set(id, { status, version });
    this.emitStatus(id);
  }

  // ---- control (simulated OPC UA machines) ------------------------------------------------

  private simDriver(id: number): { d: OpcUaDriver; m: MachineConfig } {
    const m = this.machines.get(id);
    const d = this.driverFor(id);
    if (!m) throw new DeviceUnavailableError('machine is not running (disabled or unknown)');
    if (!(d instanceof OpcUaDriver) || !m.simulated) throw new DeviceUnavailableError(`${m.name} is a real machine: it has no simulator controls`);
    return { d, m };
  }

  async setMode(id: number, mode: string): Promise<void> {
    const { d, m } = this.simDriver(id);
    await d.setMode(m, mode);
  }

  async setSpeedFactor(id: number, v: number): Promise<void> {
    const { d, m } = this.simDriver(id);
    await d.setSpeedFactor(m, v);
  }

  async reset(id: number): Promise<void> {
    const { d, m } = this.simDriver(id);
    await d.reset(m);
    this.emit('reset', id);
  }

  /** Create a pump on the Predict-Twin simulator behind an OPC UA connection. */
  async addSimulatedPump(connectionId: number, name: string, wearRate: number): Promise<void> {
    const c = this.connections.get(connectionId);
    if (!c || c.kind !== 'opcua') throw new DeviceUnavailableError('simulated pumps need an OPC UA connection to the simulator');
    const d = this.drivers.get(connectionId)?.driver;
    if (d instanceof OpcUaDriver && d.isConnected()) return d.addSimulatedPump(name, wearRate);
    // No machine uses this connection yet: one-shot session.
    const tmp = new OpcUaDriver(c.config.endpoint, c.config);
    try {
      await Promise.race([tmp.start([]), new Promise((_, rej) => setTimeout(() => rej(new DeviceUnavailableError('simulator not reachable')), 6000))]);
      await tmp.addSimulatedPump(name, wearRate);
    } finally {
      await tmp.stop();
    }
  }

  async setKnob(id: number, key: string, value: unknown): Promise<void> {
    const { d, m } = this.simDriver(id);
    await d.setKnob(m, key, value);
  }

  /** Browse an OPC UA connection (live session if running, else a one-shot probe). */
  async browse(connectionId: number, nodeId?: string): Promise<BrowseNode[]> {
    const c = this.connections.get(connectionId);
    if (!c) throw new DeviceUnavailableError('unknown connection');
    if (c.kind !== 'opcua') throw new DeviceUnavailableError('only OPC UA connections can be browsed');
    const d = this.drivers.get(connectionId)?.driver;
    if (d instanceof OpcUaDriver && d.isConnected()) return d.browse(nodeId);
    const r = await probeOpcUa(c.config.endpoint, nodeId, c.config);
    if (!r.ok) throw new DeviceUnavailableError(r.error);
    return r.nodes;
  }

  // ---- internals ------------------------------------------------------------------------------

  private emitRow(row: MergedRow): void {
    const s = this.state.get(row.machineId);
    if (!s) return;
    const reading: LiveReading = {
      machineId: row.machineId,
      ts: new Date(row.sec * 1000).toISOString(),
      values: row.values,
      ...row.values,
      quality: row.quality,
      simMode: s.mode,
      simWear: s.wear,
    };
    s.lastReadingAt = reading.ts;
    if (!s.available) this.patch(row.machineId, { available: true });
    this.emit('reading', reading);
  }

  private patch(id: number, p: Partial<MachineState>): void {
    const s = this.state.get(id);
    if (!s) return;
    const changed = (Object.keys(p) as (keyof MachineState)[]).some((k) => k !== 'wear' && p[k] !== s[k]);
    Object.assign(s, p);
    if (changed) this.emitStatus(id);
  }

  private emitStatus(id: number): void {
    const st = this.getStatus(id);
    if (st) this.emit('status', st);
  }
}

function signature(c: ConnectionConfig): string {
  return `${c.kind}:${JSON.stringify(c.config)}`;
}

export function describe(c: ConnectionConfig): string {
  if (c.kind === 'opcua') return c.config.endpoint;
  if (c.kind === 'modbus') return `modbus://${c.config.host}:${c.config.port ?? 502} (unit ${c.config.unitId ?? 1})`;
  return c.config.baseUrl;
}
