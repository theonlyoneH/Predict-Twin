/**
 * Polling drivers: Modbus TCP (e.g. ifm AL1342 IO-Link master) and ifm IoT Core JSON
 * (e.g. AL1350/AL1352). Each poll reads every sensor of every machine on the connection
 * and stamps them with one timestamp, so the merger completes a row per poll.
 *
 * Events: 'sample' (Sample), 'connected' (boolean), 'available' (machineId, boolean)
 */
import { EventEmitter } from 'node:events';
import ModbusRTU from 'modbus-serial';
import { decodeModbus, decodePdin, planModbusReads } from './decode';
import type { IoTCoreAddress, IoTCoreConnConfig, MachineConfig, ModbusAddress, ModbusConnConfig } from './types';

abstract class PollingDriver extends EventEmitter {
  protected machines: MachineConfig[] = [];
  private timer: NodeJS.Timeout | null = null;
  private connected = false;
  private busy = false;
  private failures = 0;
  private nextAttemptAt = 0;
  private stopped = false;

  constructor(protected readonly label: string, private readonly pollMs: number) {
    super();
  }

  isConnected(): boolean {
    return this.connected;
  }

  protected setConnected(v: boolean) {
    if (v === this.connected) return;
    this.connected = v;
    console.log(`[${this.label}] ${v ? 'connected' : 'not reachable'}`);
    this.emit('connected', v);
  }

  async start(machines: MachineConfig[]): Promise<void> {
    this.machines = machines;
    this.timer = setInterval(() => void this.tick(), this.pollMs);
    void this.tick();
  }

  async setMachines(machines: MachineConfig[]): Promise<void> {
    this.machines = machines;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.close().catch(() => undefined);
  }

  private async tick(): Promise<void> {
    if (this.busy || this.stopped || !this.machines.length) return;
    // Back off after failures: retry after 1, 2, 4 … max 10 s.
    if (Date.now() < this.nextAttemptAt) return;
    this.busy = true;
    const ts = new Date(Math.floor(Date.now() / 1000) * 1000 + 500);
    try {
      await this.poll(ts);
      this.failures = 0;
      this.nextAttemptAt = 0;
      this.setConnected(true);
    } catch (e) {
      this.failures++;
      this.nextAttemptAt = Date.now() + Math.min(10_000, 1000 * 2 ** (this.failures - 1));
      if (this.failures === 1 || this.failures % 30 === 0) console.warn(`[${this.label}] poll failed: ${(e as Error).message}`);
      this.setConnected(false);
      await this.close().catch(() => undefined);
    } finally {
      this.busy = false;
    }
  }

  protected abstract poll(ts: Date): Promise<void>;
  protected abstract close(): Promise<void>;
}

export class ModbusDriver extends PollingDriver {
  private client: ModbusRTU | null = null;

  constructor(private readonly cfg: ModbusConnConfig) {
    super(`modbus ${cfg.host}:${cfg.port ?? 502}`, cfg.pollMs ?? 1000);
  }

  private async ensure(): Promise<ModbusRTU> {
    if (this.client?.isOpen) return this.client;
    const c = new ModbusRTU();
    await c.connectTCP(this.cfg.host, { port: this.cfg.port ?? 502 });
    c.setID(this.cfg.unitId ?? 1);
    c.setTimeout(2000);
    this.client = c;
    return c;
  }

  protected async close(): Promise<void> {
    const c = this.client;
    this.client = null;
    if (c?.isOpen) await new Promise<void>((r) => c.close(() => r()));
  }

  protected async poll(ts: Date): Promise<void> {
    const c = await this.ensure();
    for (const m of this.machines) {
      const addrs = m.sensors.map((s) => s.address as ModbusAddress);
      const blocks = planModbusReads(addrs);
      const data = new Map<string, { start: number; regs: number[] }[]>();
      try {
        for (const b of blocks) {
          const r = b.table === 'input' ? await c.readInputRegisters(b.start, b.count) : await c.readHoldingRegisters(b.start, b.count);
          const list = data.get(b.table) ?? [];
          list.push({ start: b.start, regs: r.data });
          data.set(b.table, list);
        }
      } catch (e) {
        // Exception responses (bad address) only affect this machine; socket errors bubble up.
        if ((e as { modbusCode?: number }).modbusCode) {
          this.emit('available', m.id, false);
          continue;
        }
        throw e;
      }
      this.emit('available', m.id, true);
      for (const s of m.sensors) {
        const a = s.address as ModbusAddress;
        const block = (data.get(a.table ?? 'holding') ?? []).find((b) => a.register >= b.start && a.register < b.start + b.regs.length);
        const value = block ? decodeModbus(block.regs, block.start, a) : null;
        this.emit('sample', { machineId: m.id, key: s.key, value, severity: value == null ? 2 : 0, ts });
      }
    }
  }
}

/** ifm IoT Core (JSON over HTTP): one getdatamulti call per poll for every port's pdin. */
export class IoTCoreDriver extends PollingDriver {
  constructor(private readonly cfg: IoTCoreConnConfig) {
    super(`iotcore ${cfg.baseUrl}`, cfg.pollMs ?? 1000);
  }

  protected async close(): Promise<void> {
    /* stateless HTTP */
  }

  protected async poll(ts: Date): Promise<void> {
    const ports = new Set<number>();
    for (const m of this.machines) for (const s of m.sensors) ports.add((s.address as IoTCoreAddress).port);
    if (!ports.size) return;
    const pdin = await readPdin(this.cfg.baseUrl, [...ports]);
    for (const m of this.machines) {
      let any = false;
      for (const s of m.sensors) {
        const a = s.address as IoTCoreAddress;
        const hex = pdin.get(a.port);
        const value = hex ? decodePdin(hex, a) : null;
        if (value != null) any = true;
        this.emit('sample', { machineId: m.id, key: s.key, value, severity: value == null ? 2 : 0, ts });
      }
      this.emit('available', m.id, any);
    }
  }
}

const pdinPath = (port: number) => `/iolinkmaster/port[${port}]/iolinkdevice/pdin`;

/** POST { code: 'request', adr: '/getdatamulti', data: { datatosend: [...] } } -> port -> hex string. */
export async function readPdin(baseUrl: string, ports: number[], timeoutMs = 2500): Promise<Map<number, string>> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(baseUrl.replace(/\/$/, '') + '/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'request', cid: 1, adr: '/getdatamulti', data: { datatosend: ports.map(pdinPath) } }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { code?: number; data?: Record<string, { code?: number; data?: string }> };
    const out = new Map<number, string>();
    for (const p of ports) {
      const item = body.data?.[pdinPath(p)];
      if (item && (item.code ?? 200) === 200 && typeof item.data === 'string') out.set(p, item.data);
    }
    return out;
  } finally {
    clearTimeout(t);
  }
}

/** "Test connection" for the wizard: one read, no retries. */
export async function probeModbus(cfg: ModbusConnConfig, register = 0, count = 8, table: 'holding' | 'input' = 'holding') {
  const c = new ModbusRTU();
  try {
    await Promise.race([
      c.connectTCP(cfg.host, { port: cfg.port ?? 502 }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timed out after 4 s')), 4000)),
    ]);
    c.setID(cfg.unitId ?? 1);
    c.setTimeout(2000);
    const r = table === 'input' ? await c.readInputRegisters(register, count) : await c.readHoldingRegisters(register, count);
    return { ok: true as const, registers: r.data, start: register, table };
  } catch (e) {
    return { ok: false as const, error: (e as Error).message };
  } finally {
    if (c.isOpen) c.close(() => undefined);
  }
}

export async function probeIoTCore(cfg: IoTCoreConnConfig, ports = [1, 2, 3, 4, 5, 6, 7, 8]) {
  try {
    const pdin = await readPdin(cfg.baseUrl, ports, 4000);
    return { ok: true as const, ports: Object.fromEntries([...pdin.entries()].map(([p, h]) => [String(p), h])) };
  } catch (e) {
    return { ok: false as const, error: (e as Error).message };
  }
}
