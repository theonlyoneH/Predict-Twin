/**
 * OPC UA driver: one client/session per endpoint; any node per sensor.
 * Simulated machines additionally expose <prefix>.Mode / .SpeedFactor / .Sim.Wear / Reset().
 *
 * Events: 'sample' (Sample), 'connected' (boolean), 'available' (machineId, boolean),
 *         'sim' (machineId, {mode?, speedFactor?, wear?}), 'reset' (machineId)
 */
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import {
  AttributeIds,
  BrowseDirection,
  ClientMonitoredItem,
  ClientSession,
  ClientSubscription,
  DataChangeFilter,
  DataChangeTrigger,
  DataType,
  DataValue,
  DeadbandType,
  MessageSecurityMode,
  UserTokenType,
  NodeClass,
  OPCUAClient,
  SecurityPolicy,
  StatusCode,
  TimestampsToReturn,
  OPCUACertificateManager,
} from 'node-opcua';
import { scaleValue } from './decode';
import { config as appConfig } from '../config';
import type { MachineConfig, OpcUaAddress, OpcUaConnConfig } from './types';

/**
 * Client security for one connection: message security (None / Sign / SignAndEncrypt + policy) and the user identity.
 * node-opcua creates the client's application certificate on first use (PKI folder under OPCUA_PKI_DIR, default
 * node-opcua's per-user folder). With Sign/SignAndEncrypt the server must trust that certificate (servers in this
 * repo accept new ones automatically unless OPCUA_AUTO_ACCEPT_CERTS=false, the default in the Docker stack; then trust it
 * once with scripts/opcua-trust.mjs, e.g. `npm run opcua:trust -- simulator/pki trust PredictTwinBackend`).
 */
export function clientSecurity(c: Partial<OpcUaConnConfig> = {}) {
  const mode = c.securityMode ?? appConfig.opcuaSecurityMode;
  const policy = c.securityPolicy ?? (mode === 'None' ? 'None' : appConfig.opcuaSecurityPolicy);
  const username = c.username ?? appConfig.opcuaUser ?? undefined;
  const password = c.username ? (c.password ?? '') : (appConfig.opcuaPassword ?? '');
  return {
    securityMode: MessageSecurityMode[mode],
    securityPolicy: SecurityPolicy[policy as keyof typeof SecurityPolicy] ?? SecurityPolicy.None,
    userIdentity: username ? { type: UserTokenType.UserName as const, userName: username, password } : { type: UserTokenType.Anonymous as const },
    label: `${mode}${mode === 'None' ? '' : `/${policy}`}${username ? `, user ${username}` : ''}`,
  };
}

let certManager: OPCUACertificateManager | undefined;

/**
 * With OPCUA_PKI_DIR set (the Docker stack mounts a volume there) the client certificate and the server certificates
 * it has seen are kept in <OPCUA_PKI_DIR>/backend, so a rebuilt container presents the same certificate and the
 * servers' one-time trust step stays valid. Without it node-opcua uses its per-user default folder (local dev).
 * One manager for every client of this process (the live connections and "Test connection").
 */
export function clientCertificateOptions(env: NodeJS.ProcessEnv = process.env): { clientCertificateManager?: OPCUACertificateManager } {
  if (!env.OPCUA_PKI_DIR) return {};
  certManager ??= new OPCUACertificateManager({ rootFolder: join(env.OPCUA_PKI_DIR, 'backend'), automaticallyAcceptUnknownCertificate: true });
  return { clientCertificateManager: certManager };
}

/** OPC UA StatusCode -> 0 good, 1 uncertain, 2 bad (top two bits of the code). */
export function severity(sc: StatusCode | undefined): number {
  if (!sc) return 0;
  const s = (sc.value >>> 30) & 0x3;
  return s === 0 ? 0 : s === 1 ? 1 : 2;
}

/** Writable simulation knobs per profile (pi-agent --simulate publishes these under <prefix>.Sim). */
export const SIM_KNOBS: Record<string, { key: string; node: string; type: 'Boolean' | 'Double'; label: string }[]> = {
  'raspberry-pi-4b': [
    { key: 'fanOk', node: 'FanOk', type: 'Boolean', label: 'Fan working' },
    { key: 'targetLoad', node: 'TargetLoad', type: 'Double', label: 'CPU load (-1 = automatic cycle)' },
    { key: 'underVoltage', node: 'UnderVoltage', type: 'Boolean', label: 'Weak power supply' },
  ],
  // simulator/src/devices.ts (npm --prefix simulator run sim:devices)
  'pcb-sensor': [
    { key: 'regulatorOk', node: 'RegulatorOk', type: 'Boolean', label: 'Regulator healthy' },
    { key: 'sensorOk', node: 'SensorOk', type: 'Boolean', label: 'Sensor connector seated' },
  ],
  'laser-distance': [
    { key: 'lensClean', node: 'LensClean', type: 'Boolean', label: 'Lens clean' },
    { key: 'laserOk', node: 'LaserOk', type: 'Boolean', label: 'Laser diode healthy' },
  ],
  'ultrasonic-level': [
    { key: 'faceClean', node: 'FaceClean', type: 'Boolean', label: 'Transducer face clean' },
    { key: 'transducerOk', node: 'TransducerOk', type: 'Boolean', label: 'Transducer healthy' },
  ],
};

export class DeviceUnavailableError extends Error {
  constructor(message = 'device not connected') {
    super(message);
  }
}

export interface BrowseNode {
  nodeId: string;
  browseName: string;
  displayName: string;
  nodeClass: 'Object' | 'Variable' | 'Method' | 'Other';
  dataType?: string;
  value?: unknown;
}

export class OpcUaDriver extends EventEmitter {
  private client: OPCUAClient;
  private session: ClientSession | null = null;
  private subscription: ClientSubscription | null = null;
  private machines: MachineConfig[] = [];
  private connected = false;
  private stopped = false;
  private lastWear = new Map<number, number | null>();

  private readonly sec: ReturnType<typeof clientSecurity>;

  constructor(readonly endpoint: string, security: Partial<OpcUaConnConfig> = {}) {
    super();
    this.sec = clientSecurity(security);
    this.client = OPCUAClient.create({
      applicationName: 'PredictTwinBackend',
      ...clientCertificateOptions(),
      endpointMustExist: false,
      securityMode: this.sec.securityMode,
      securityPolicy: this.sec.securityPolicy,
      keepSessionAlive: true,
      connectionStrategy: { maxRetry: -1, initialDelay: 1000, maxDelay: 10_000 },
    });
    this.client.on('backoff', (retry: number, delay: number) => {
      if (retry % 10 === 0) console.warn(`[opcua] cannot reach ${endpoint} (attempt ${retry + 1}), retrying in ${delay}ms`);
    });
    this.client.on('connection_lost', () => this.setConnected(false));
    this.client.on('connection_reestablished', () => this.setConnected(true));
  }

  isConnected(): boolean {
    return this.connected;
  }

  private setConnected(v: boolean) {
    if (v === this.connected) return;
    this.connected = v;
    console.log(`[opcua] ${this.endpoint} ${v ? 'connected' : 'connection lost'}`);
    this.emit('connected', v);
  }

  async start(machines: MachineConfig[]): Promise<void> {
    this.machines = machines;
    await this.client.connect(this.endpoint); // retries forever
    if (this.stopped) return;
    this.session = await this.client.createSession(this.sec.userIdentity);
    if (this.sec.label !== 'None') console.log(`[opcua] ${this.endpoint}: secure session (${this.sec.label})`);
    this.session.on('session_closed', () => this.setConnected(false));
    this.setConnected(true);
    await this.subscribe();
  }

  /** Replace the machine set (added/edited/removed machines) without reconnecting. */
  async setMachines(machines: MachineConfig[]): Promise<void> {
    this.machines = machines;
    if (this.session) await this.subscribe();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    try {
      await this.subscription?.terminate();
      await this.session?.close();
    } catch {
      /* already gone */
    }
    await this.client.disconnect().catch(() => undefined);
  }

  private async subscribe(): Promise<void> {
    const session = this.session!;
    await this.subscription?.terminate().catch(() => undefined);
    this.subscription = ClientSubscription.create(session, {
      requestedPublishingInterval: 1000,
      requestedLifetimeCount: 600,
      requestedMaxKeepAliveCount: 10,
      maxNotificationsPerPublish: 2000,
      publishingEnabled: true,
      priority: 10,
    });

    for (const m of this.machines) {
      // Probe the first sensor node: a machine whose nodes are missing is marked unavailable, never fatal.
      const first = m.sensors[0]?.address as OpcUaAddress | undefined;
      let ok = !!first;
      if (first) {
        const [dv] = await session.read([{ nodeId: first.nodeId, attributeId: AttributeIds.Value }]).catch(() => [undefined]);
        ok = !!dv && severity(dv.statusCode) < 2;
        if (!ok) console.warn(`[opcua] ${m.name}: node ${first.nodeId} not found on ${this.endpoint}, marked unavailable`);
      }
      this.emit('available', m.id, ok);
      if (!ok) continue;

      // Sensors use trigger StatusValueTimestamp: a value that stays the same (a flag, disk usage) but
      // gets a new source timestamp every second still produces a notification, so rows complete
      // every second instead of being forward-filled as "uncertain".
      const tsFilter = new DataChangeFilter({ trigger: DataChangeTrigger.StatusValueTimestamp, deadbandType: DeadbandType.None });
      const monitor = (nodeId: string, sampling: number, onChange: (dv: DataValue) => void, everyTimestamp = false) => {
        const item = ClientMonitoredItem.create(
          this.subscription!,
          { nodeId, attributeId: AttributeIds.Value },
          { samplingInterval: sampling, discardOldest: true, queueSize: 10, ...(everyTimestamp ? { filter: tsFilter } : {}) },
          TimestampsToReturn.Both,
        );
        item.on('changed', onChange);
        item.on('err', (msg: string) => console.error(`[opcua] ${m.name} ${nodeId}: ${msg}`));
      };

      for (const s of m.sensors) {
        const a = s.address as OpcUaAddress;
        monitor(a.nodeId, 1000, (dv) => {
          if (this.stopped) return;
          const v = dv.value?.value;
          const num = typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'number' && Number.isFinite(v) ? scaleValue(v, a) : null;
          this.emit('sample', {
            machineId: m.id,
            key: s.key,
            value: num,
            severity: severity(dv.statusCode),
            ts: dv.sourceTimestamp ?? dv.serverTimestamp ?? new Date(),
          });
        }, true);
      }

      if (m.simulated && m.opcPrefix && m.profile !== 'pump') {
        for (const k of SIM_KNOBS[m.profile] ?? []) {
          monitor(`ns=1;s=${m.opcPrefix}.Sim.${k.node}`, 500, (dv) => {
            if (severity(dv.statusCode) === 0) this.emit('knob', m.id, k.key, dv.value?.value ?? null);
          });
        }
      }
      if (m.simulated && m.opcPrefix && m.profile === 'pump') {
        const p = `ns=1;s=${m.opcPrefix}`;
        monitor(`${p}.Mode`, 500, (dv) => this.emit('sim', m.id, { mode: dv.value?.value ?? null }));
        monitor(`${p}.SpeedFactor`, 500, (dv) => this.emit('sim', m.id, { speedFactor: dv.value?.value ?? null }));
        monitor(`${p}.Sim.Wear`, 500, (dv) => {
          const wear = severity(dv.statusCode) === 0 ? (dv.value?.value ?? null) : null;
          const prev = this.lastWear.get(m.id);
          this.lastWear.set(m.id, wear);
          this.emit('sim', m.id, { wear });
          // Wear back to 0 = part replaced, also when Reset() was called from outside (e.g. UaExpert).
          if (prev != null && prev > 0 && wear === 0) this.emit('reset', m.id);
        });
      }
    }
  }

  // ---- simulator control ----------------------------------------------------------

  private requireSim(m: MachineConfig): ClientSession {
    if (!this.session || !this.connected) throw new DeviceUnavailableError('OPC UA server not connected');
    if (!m.simulated || !m.opcPrefix) throw new DeviceUnavailableError(`${m.name} is not a simulated machine`);
    return this.session;
  }

  async setMode(m: MachineConfig, mode: string): Promise<void> {
    const sc = await this.requireSim(m).write({
      nodeId: `ns=1;s=${m.opcPrefix}.Mode`,
      attributeId: AttributeIds.Value,
      value: { value: { dataType: DataType.String, value: mode } },
    });
    if (severity(sc) !== 0) throw new Error(`write ${m.name}.Mode failed: ${sc.toString()}`);
  }

  async setSpeedFactor(m: MachineConfig, v: number): Promise<void> {
    const sc = await this.requireSim(m).write({
      nodeId: `ns=1;s=${m.opcPrefix}.SpeedFactor`,
      attributeId: AttributeIds.Value,
      value: { value: { dataType: DataType.Double, value: v } },
    });
    if (severity(sc) !== 0) throw new Error(`write ${m.name}.SpeedFactor failed: ${sc.toString()}`);
  }

  async reset(m: MachineConfig): Promise<void> {
    const res = await this.requireSim(m).call({ objectId: `ns=1;s=${m.opcPrefix}`, methodId: `ns=1;s=${m.opcPrefix}.Reset`, inputArguments: [] });
    if (severity(res.statusCode) !== 0) throw new Error(`${m.name}.Reset failed: ${res.statusCode.toString()}`);
  }

  /** Ask the Predict-Twin simulator to create a new simulated pump (Simulator.AddMachine). */
  async addSimulatedPump(name: string, wearRate: number): Promise<void> {
    if (!this.session || !this.connected) throw new DeviceUnavailableError('OPC UA server not connected');
    const res = await this.session.call({
      objectId: 'ns=1;s=Simulator',
      methodId: 'ns=1;s=Simulator.AddMachine',
      inputArguments: [
        { dataType: DataType.String, value: name },
        { dataType: DataType.Double, value: wearRate },
      ],
    });
    if (severity(res.statusCode) !== 0) {
      throw new DeviceUnavailableError(`the server cannot create simulated machines (${res.statusCode.name}); is it the Predict-Twin simulator?`);
    }
  }

  /** Write one simulation knob (e.g. the simulated Pi's FanOk). */
  async setKnob(m: MachineConfig, key: string, value: unknown): Promise<void> {
    const session = this.requireSim(m);
    const k = (SIM_KNOBS[m.profile] ?? []).find((x) => x.key === key);
    if (!k) throw new DeviceUnavailableError(`${m.name} has no simulation knob "${key}"`);
    const v = k.type === 'Boolean' ? !!value : Number(value);
    if (k.type === 'Double' && !Number.isFinite(v as number)) throw new DeviceUnavailableError(`${key} must be a number`);
    const sc = await session.write({
      nodeId: `ns=1;s=${m.opcPrefix}.Sim.${k.node}`,
      attributeId: AttributeIds.Value,
      value: { value: { dataType: k.type === 'Boolean' ? DataType.Boolean : DataType.Double, value: v } },
    });
    if (severity(sc) !== 0) throw new Error(`write ${m.name}.Sim.${k.node} failed: ${sc.toString()}`);
  }

  // ---- browsing (add-machine wizard) -------------------------------------------------

  async browse(nodeId = 'ns=0;i=85'): Promise<BrowseNode[]> {
    if (!this.session || !this.connected) throw new DeviceUnavailableError('OPC UA server not connected');
    return browseSession(this.session, nodeId);
  }
}

export async function browseSession(session: ClientSession, nodeId: string): Promise<BrowseNode[]> {
  const res = await session.browse({
    nodeId,
    browseDirection: BrowseDirection.Forward,
    referenceTypeId: 'HierarchicalReferences',
    includeSubtypes: true,
    nodeClassMask: NodeClass.Object | NodeClass.Variable | NodeClass.Method,
    resultMask: 63,
  });
  const refs = res.references ?? [];
  const vars = refs.filter((r) => r.nodeClass === NodeClass.Variable);
  const values = vars.length
    ? await session.read(vars.map((r) => ({ nodeId: r.nodeId, attributeId: AttributeIds.Value }))).catch(() => [])
    : [];
  const byId = new Map(vars.map((r, i) => [r.nodeId.toString(), values[i] as DataValue | undefined]));
  return refs
    .filter((r) => !r.browseName.name?.startsWith('Server') || nodeId !== 'ns=0;i=85')
    .map((r) => {
      const dv = byId.get(r.nodeId.toString());
      return {
        nodeId: r.nodeId.toString(),
        browseName: r.browseName.toString(),
        displayName: r.displayName.text ?? r.browseName.name ?? '',
        nodeClass: r.nodeClass === NodeClass.Object ? 'Object' : r.nodeClass === NodeClass.Variable ? 'Variable' : r.nodeClass === NodeClass.Method ? 'Method' : 'Other',
        dataType: dv?.value ? DataType[dv.value.dataType] : undefined,
        value: dv?.value?.value,
      } as BrowseNode;
    });
}

/** One-shot connect + browse/read for "Test connection" (no retries). */
export async function probeOpcUa(
  endpoint: string,
  nodeId?: string,
  security: Partial<OpcUaConnConfig> = {},
): Promise<{ ok: true; nodes: BrowseNode[] } | { ok: false; error: string }> {
  const sec = clientSecurity(security);
  const client = OPCUAClient.create({
    applicationName: 'PredictTwinProbe',
    ...clientCertificateOptions(),
    endpointMustExist: false,
    securityMode: sec.securityMode,
    securityPolicy: sec.securityPolicy,
    connectionStrategy: { maxRetry: 0, initialDelay: 500, maxDelay: 1000 },
  });
  const timeout = new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timed out after 6 s')), 6000));
  try {
    return await Promise.race([
      (async () => {
        await client.connect(endpoint);
        const session = await client.createSession(sec.userIdentity);
        const nodes = await browseSession(session, nodeId ?? 'ns=0;i=85');
        await session.close();
        return { ok: true as const, nodes };
      })(),
      timeout,
    ]);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  } finally {
    await client.disconnect().catch(() => undefined);
  }
}
