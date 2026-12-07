/** DB access + validation for connections, machines and their sensors; profile templates. */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../models';
import { OPCUA_POLICIES, type ConnectionConfig, type ConnectionKind, type MachineConfig, type SensorConfig } from './types';

export class ValidationError extends Error {}

// ---- profiles ------------------------------------------------------------------------

export interface ProfileSensor extends Partial<Omit<SensorConfig, 'address'>> {
  key: string;
  label: string;
  address: Record<string, unknown>;
}
export interface Profile {
  id: string;
  name: string;
  description: string;
  connectionKind: ConnectionKind | null;
  twin: string;
  simulatable: boolean;
  addressHelp?: string;
  defaultEndpoint?: string;
  defaultPrefix?: string;
  defaultConnection?: Record<string, unknown>;
  model: { features: string[]; pretrained?: string; residual?: { target: string; inputs: string[]; name: string }; baselineMinutes?: number; baselineHelp?: string };
  sensors: ProfileSensor[];
}

export const PROFILES_DIR = resolve(__dirname, '..', '..', 'profiles');

export function loadProfiles(dir = PROFILES_DIR): Profile[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Profile)
    .sort((a, b) => (a.id === 'custom' ? 1 : b.id === 'custom' ? -1 : a.name.localeCompare(b.name)));
}

export function getProfile(id: string): Profile | undefined {
  return loadProfiles().find((p) => p.id === id);
}

// ---- validation ------------------------------------------------------------------------

const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);

export function validateConnection(kind: unknown, config: unknown): { kind: ConnectionKind; config: Record<string, unknown> } {
  const c = (config ?? {}) as Record<string, unknown>;
  if (kind === 'opcua') {
    if (typeof c.endpoint !== 'string' || !/^opc\.tcp:\/\/[^\s]+$/.test(c.endpoint)) throw new ValidationError('OPC UA endpoint must look like opc.tcp://host:4840/path');
    const out: Record<string, unknown> = { endpoint: c.endpoint.trim() };
    if (c.securityMode != null && c.securityMode !== '') {
      if (!['None', 'Sign', 'SignAndEncrypt'].includes(String(c.securityMode))) throw new ValidationError('OPC UA security mode must be None, Sign or SignAndEncrypt');
      out.securityMode = c.securityMode;
    }
    if (c.securityPolicy != null && c.securityPolicy !== '') {
      if (!(OPCUA_POLICIES as readonly string[]).includes(String(c.securityPolicy))) throw new ValidationError(`OPC UA security policy must be one of ${OPCUA_POLICIES.join(', ')}`);
      out.securityPolicy = c.securityPolicy;
    }
    if ((out.securityMode ?? 'None') !== 'None' && out.securityPolicy === 'None') throw new ValidationError('Sign / SignAndEncrypt need a security policy other than None');
    if (out.securityMode === 'None' && out.securityPolicy && out.securityPolicy !== 'None') throw new ValidationError('security mode None needs security policy None');
    if (typeof c.username === 'string' && c.username.trim()) {
      out.username = c.username.trim().slice(0, 120);
      if (typeof c.password === 'string') out.password = c.password.slice(0, 200);
    }
    return { kind, config: out };
  }
  if (kind === 'modbus') {
    if (typeof c.host !== 'string' || !c.host.trim()) throw new ValidationError('Modbus host is required');
    const port = c.port == null ? 502 : Number(c.port);
    const unitId = c.unitId == null ? 1 : Number(c.unitId);
    const pollMs = c.pollMs == null ? 1000 : Number(c.pollMs);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ValidationError('Modbus port must be 1-65535');
    if (!Number.isInteger(unitId) || unitId < 0 || unitId > 255) throw new ValidationError('Modbus unit id must be 0-255');
    if (!(pollMs >= 200 && pollMs <= 60000)) throw new ValidationError('poll interval must be 200-60000 ms');
    return { kind, config: { host: c.host.trim(), port, unitId, pollMs } };
  }
  if (kind === 'iotcore') {
    if (typeof c.baseUrl !== 'string' || !/^https?:\/\/[^\s]+$/.test(c.baseUrl)) throw new ValidationError('IoT Core URL must look like http://192.168.1.250');
    const pollMs = c.pollMs == null ? 1000 : Number(c.pollMs);
    if (!(pollMs >= 200 && pollMs <= 60000)) throw new ValidationError('poll interval must be 200-60000 ms');
    return { kind, config: { baseUrl: c.baseUrl.trim().replace(/\/$/, ''), pollMs } };
  }
  throw new ValidationError('connection kind must be opcua, modbus or iotcore');
}

export function validateAddress(kind: ConnectionKind, a: unknown, label: string): Record<string, unknown> {
  const x = (a ?? {}) as Record<string, unknown>;
  const scaling: Record<string, unknown> = {};
  if (x.scale != null) {
    if (!num(x.scale) || x.scale === 0) throw new ValidationError(`${label}: scale must be a non-zero number`);
    scaling.scale = x.scale;
  }
  if (x.offset != null) {
    if (!num(x.offset)) throw new ValidationError(`${label}: offset must be a number`);
    scaling.offset = x.offset;
  }
  if (kind === 'opcua') {
    if (typeof x.nodeId !== 'string' || !/^(ns=\d+;)?[isgb]=.+/.test(x.nodeId)) throw new ValidationError(`${label}: NodeId must look like ns=1;s=Machine.Value`);
    return { nodeId: x.nodeId, ...scaling };
  }
  if (kind === 'modbus') {
    const register = Number(x.register);
    if (!Number.isInteger(register) || register < 0 || register > 65535) throw new ValidationError(`${label}: register must be 0-65535`);
    const type = x.type ?? 'int16';
    if (!['int16', 'uint16', 'int32', 'uint32', 'float32'].includes(String(type))) throw new ValidationError(`${label}: unknown register type`);
    const table = x.table ?? 'holding';
    if (table !== 'holding' && table !== 'input') throw new ValidationError(`${label}: table must be holding or input`);
    const out: Record<string, unknown> = { table, register, type, ...scaling };
    if (x.wordOrder === 'LE') out.wordOrder = 'LE';
    if (x.bitLength != null) {
      const bl = Number(x.bitLength);
      const bo = Number(x.bitOffset ?? 0);
      if (!Number.isInteger(bl) || bl < 1 || bl > 32 || !Number.isInteger(bo) || bo < 0 || bo + bl > 32) throw new ValidationError(`${label}: bad bit field`);
      Object.assign(out, { bitOffset: bo, bitLength: bl, signed: !!x.signed });
    }
    return out;
  }
  const port = Number(x.port);
  const bo = Number(x.bitOffset);
  const bl = Number(x.bitLength);
  if (!Number.isInteger(port) || port < 1 || port > 16) throw new ValidationError(`${label}: port must be 1-16`);
  if (!Number.isInteger(bo) || bo < 0 || !Number.isInteger(bl) || bl < 1 || bl > 64 || bo + bl > 32 * 8) throw new ValidationError(`${label}: bad bit offset/length`);
  return { port, bitOffset: bo, bitLength: bl, signed: !!x.signed, ...scaling };
}

export function validateSensors(kind: ConnectionKind, raw: unknown): SensorConfig[] {
  if (!Array.isArray(raw)) throw new ValidationError('sensors must be a list');
  if (raw.length === 0) throw new ValidationError('add at least one sensor');
  if (raw.length > 64) throw new ValidationError('at most 64 sensors per machine');
  const seen = new Set<string>();
  return raw.map((s, i) => {
    const x = (s ?? {}) as Record<string, unknown>;
    const key = String(x.key ?? '');
    const label = String(x.label ?? '').trim() || key;
    if (!KEY_RE.test(key)) throw new ValidationError(`sensor ${i + 1}: key must be lower_case letters/digits/_ starting with a letter`);
    if (seen.has(key)) throw new ValidationError(`sensor key "${key}" is used twice`);
    seen.add(key);
    const op = x.limitOp == null || x.limitOp === '' ? null : x.limitOp;
    if (op !== null && op !== '>' && op !== '<') throw new ValidationError(`${label}: limit must be > or <`);
    const lv = x.limitValue == null || x.limitValue === '' ? null : Number(x.limitValue);
    const lc = x.limitClear == null || x.limitClear === '' ? lv : Number(x.limitClear);
    if (op && (lv == null || !Number.isFinite(lv) || lc == null || !Number.isFinite(lc))) throw new ValidationError(`${label}: limit needs a value`);
    if (op === '>' && lc! > lv!) throw new ValidationError(`${label}: the clear value must be at or below the alarm value`);
    if (op === '<' && lc! < lv!) throw new ValidationError(`${label}: the clear value must be at or above the alarm value`);
    const digits = x.digits == null ? 1 : Number(x.digits);
    return {
      key,
      label: label.slice(0, 80),
      unit: String(x.unit ?? '').slice(0, 16),
      digits: Number.isInteger(digits) && digits >= 0 && digits <= 4 ? digits : 1,
      kind: x.kind === 'flag' ? 'flag' : 'analog',
      address: validateAddress(kind, x.address, label) as unknown as SensorConfig['address'],
      modelFeature: x.kind === 'flag' ? false : x.modelFeature !== false,
      limitOp: op as SensorConfig['limitOp'],
      limitValue: op ? lv : null,
      limitClear: op ? lc : null,
      twinPart: x.twinPart ? String(x.twinPart).slice(0, 32) : null,
      sort: i,
    };
  });
}

// ---- queries ---------------------------------------------------------------------------------

export async function listConnections(): Promise<ConnectionConfig[]> {
  const rows = await sequelize.query<{ id: number; name: string; kind: ConnectionKind; config: Record<string, unknown>; enabled: boolean }>(
    `SELECT id, name, kind, config, enabled FROM connections ORDER BY id`,
    { type: QueryTypes.SELECT },
  );
  return rows as unknown as ConnectionConfig[];
}

interface MachineRow {
  id: number;
  name: string;
  location: string | null;
  description: string | null;
  profile: string;
  twin: string;
  enabled: boolean;
  simulated: boolean;
  opc_prefix: string | null;
  connection_id: number | null;
  twin_spec: MachineConfig['twinSpec'];
}
interface SensorRow {
  machine_id: number;
  key: string;
  label: string;
  unit: string;
  digits: number;
  kind: 'analog' | 'flag';
  address: SensorConfig['address'];
  model_feature: boolean;
  limit_op: '>' | '<' | null;
  limit_value: number | null;
  limit_clear: number | null;
  twin_part: string | null;
  sort: number;
}

export async function listMachineConfigs(opts: { enabledOnly?: boolean } = {}): Promise<MachineConfig[]> {
  const ms = await sequelize.query<MachineRow>(
    `SELECT id, name, location, description, profile, twin, twin_spec, enabled, simulated, opc_prefix, connection_id
     FROM machines ${opts.enabledOnly ? 'WHERE enabled' : ''} ORDER BY id`,
    { type: QueryTypes.SELECT },
  );
  const ss = await sequelize.query<SensorRow>(`SELECT * FROM machine_sensors ORDER BY machine_id, sort, key`, { type: QueryTypes.SELECT });
  return ms.map((m) => ({
    id: m.id,
    name: m.name,
    location: m.location,
    description: m.description,
    profile: m.profile,
    twin: m.twin,
    twinSpec: m.twin_spec ?? null,
    enabled: m.enabled,
    simulated: m.simulated,
    opcPrefix: m.opc_prefix,
    connectionId: m.connection_id,
    sensors: ss
      .filter((s) => s.machine_id === m.id)
      .map((s) => ({
        key: s.key,
        label: s.label,
        unit: s.unit,
        digits: s.digits,
        kind: s.kind,
        address: s.address,
        modelFeature: s.model_feature,
        limitOp: s.limit_op,
        limitValue: s.limit_value,
        limitClear: s.limit_clear,
        twinPart: s.twin_part,
        sort: s.sort,
      })),
  }));
}

export async function getMachineConfig(id: number): Promise<MachineConfig | undefined> {
  return (await listMachineConfigs()).find((m) => m.id === id);
}

export async function replaceSensors(machineId: number, sensors: SensorConfig[], t: Transaction): Promise<void> {
  await sequelize.query(`DELETE FROM machine_sensors WHERE machine_id = :m`, { replacements: { m: machineId }, transaction: t });
  for (const s of sensors) {
    await sequelize.query(
      `INSERT INTO machine_sensors (machine_id, key, label, unit, digits, kind, address, model_feature, limit_op, limit_value, limit_clear, twin_part, sort)
       VALUES (:m, :key, :label, :unit, :digits, :kind, CAST(:address AS jsonb), :mf, :op, :lv, :lc, :tp, :sort)`,
      {
        replacements: {
          m: machineId,
          key: s.key,
          label: s.label,
          unit: s.unit,
          digits: s.digits,
          kind: s.kind,
          address: JSON.stringify(s.address),
          mf: s.modelFeature,
          op: s.limitOp,
          lv: s.limitValue,
          lc: s.limitClear,
          tp: s.twinPart,
          sort: s.sort,
        },
        transaction: t,
      },
    );
  }
}

/** Store a machine's twin type and generated-twin spec. */
export async function saveTwin(machineId: number, twin: string, spec: MachineConfig['twinSpec']): Promise<void> {
  await sequelize.query(`UPDATE machines SET twin = :twin, twin_spec = CAST(:spec AS jsonb) WHERE id = :id`, {
    replacements: { id: machineId, twin, spec: spec ? JSON.stringify(spec) : null },
  });
}
