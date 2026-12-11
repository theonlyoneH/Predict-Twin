/**
 * Configuration shapes for machines, their sensors and the connections they are read through.
 * Stored in connections / machines / machine_sensors (migration 007).
 */

export type ConnectionKind = 'opcua' | 'modbus' | 'iotcore';

export type OpcUaSecurityMode = 'None' | 'Sign' | 'SignAndEncrypt';
export const OPCUA_POLICIES = ['None', 'Basic256Sha256', 'Aes128_Sha256_RsaOaep', 'Aes256_Sha256_RsaPss'] as const;
export type OpcUaSecurityPolicy = (typeof OPCUA_POLICIES)[number];
export interface OpcUaConnConfig {
  endpoint: string;
  /** Omitted: OPCUA_SECURITY_MODE / OPCUA_SECURITY_POLICY from the backend environment (default None). */
  securityMode?: OpcUaSecurityMode;
  securityPolicy?: OpcUaSecurityPolicy;
  /** User name login on the server; omitted = anonymous (or OPCUA_USER / OPCUA_PASSWORD). */
  username?: string;
  password?: string;
}
export interface ModbusConnConfig {
  host: string;
  port?: number; // 502
  unitId?: number; // 1
  pollMs?: number; // 1000
}
export interface IoTCoreConnConfig {
  /** e.g. http://192.168.1.100 */
  baseUrl: string;
  pollMs?: number; // 1000
}

export type ConnectionConfig =
  | { id: number; name: string; kind: 'opcua'; config: OpcUaConnConfig; enabled: boolean }
  | { id: number; name: string; kind: 'modbus'; config: ModbusConnConfig; enabled: boolean }
  | { id: number; name: string; kind: 'iotcore'; config: IoTCoreConnConfig; enabled: boolean };

/** Linear conversion raw -> engineering units: value = raw * scale + offset. */
interface Scaling {
  scale?: number;
  offset?: number;
}

export interface OpcUaAddress extends Scaling {
  nodeId: string;
}

export type ModbusType = 'int16' | 'uint16' | 'int32' | 'uint32' | 'float32';
export interface ModbusAddress extends Scaling {
  table?: 'holding' | 'input'; // default holding
  register: number; // 0-based
  type?: ModbusType; // default int16
  /** 32-bit values: 'BE' = high word first (default), 'LE' = low word first. */
  wordOrder?: 'BE' | 'LE';
  /** Optional bit field inside the register value (e.g. a flag or a packed IO-Link value). */
  bitOffset?: number;
  bitLength?: number;
  signed?: boolean; // for bit fields
}

/** IO-Link process data of one master port, read via ifm IoT Core (…/port[n]/iolinkdevice/pdin). */
export interface IoTCoreAddress extends Scaling {
  port: number; // 1-based
  /** IODD convention: bit offset counted from the least significant bit of the process data. */
  bitOffset: number;
  bitLength: number;
  signed?: boolean;
}

export type SensorAddress = OpcUaAddress | ModbusAddress | IoTCoreAddress;

export interface SensorConfig {
  key: string;
  label: string;
  unit: string;
  digits: number;
  kind: 'analog' | 'flag';
  address: SensorAddress;
  modelFeature: boolean;
  limitOp: '>' | '<' | null;
  limitValue: number | null;
  limitClear: number | null;
  twinPart: string | null;
  sort: number;
}

export interface MachineConfig {
  id: number;
  name: string;
  location: string | null;
  description: string | null;
  profile: string;
  /** Built-in twin ('pump', 'pi', 'pcb', 'laser', 'level') or 'generated' (described by twinSpec). */
  twin: string;
  twinSpec: import('../twin/spec').TwinSpec | null;
  enabled: boolean;
  simulated: boolean;
  /** OPC UA browse prefix of a simulated machine (Mode / SpeedFactor / Reset / Sim.Wear live under it). */
  opcPrefix: string | null;
  connectionId: number | null;
  sensors: SensorConfig[];
}

/** One raw value from a driver. */
export interface Sample {
  machineId: number;
  key: string;
  value: number | null;
  /** 0 good, 1 uncertain, 2 bad */
  severity: number;
  ts: Date;
}
