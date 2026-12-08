import type { Alert, Connection, HealthResult, MachineConfig, Profile } from '../types';

export function alert(over: Partial<Alert> = {}): Alert {
  return {
    id: 1,
    machineId: 1,
    ruleId: 'temperature_high',
    severity: 'warning',
    status: 'active',
    source: 'threshold',
    message: 'Temperature above limit',
    value: 81.23,
    threshold: 80,
    raisedAt: '2026-12-08T10:00:00.000Z',
    acknowledgedAt: null,
    acknowledgedBy: null,
    resolvedAt: null,
    resolvedReason: null,
    ...over,
  };
}

export function health(over: Partial<HealthResult> = {}): HealthResult {
  return {
    machineId: 1,
    ts: '2026-12-08T10:00:00.000Z',
    anomalyScore: 0.1,
    ifHealth: 95,
    earlyWarning: false,
    mdScore: 1,
    healthPct: 97,
    failureRisk: 3,
    contributions: null,
    deviationSigma: null,
    ttfRealS: null,
    rulLowS: null,
    rulHighS: null,
    modelVersion: 'v2',
    ...over,
  };
}

export const customProfile: Profile = {
  id: 'custom',
  name: 'Custom machine',
  description: 'Any device: you add the sensors',
  connectionKind: null,
  twin: 'generic',
  simulatable: false,
  model: { features: [], baselineMinutes: 30 },
  sensors: [],
};

export const pumpProfile: Profile = {
  id: 'pump',
  name: 'Electric motor + pump (OPC UA)',
  description: 'Motor-pump on the simulator',
  connectionKind: 'opcua',
  twin: 'pump',
  simulatable: true,
  defaultPrefix: 'M1',
  defaultEndpoint: 'opc.tcp://localhost:4840/UA/PredictTwin',
  model: { features: ['temperature', 'vibration'], pretrained: 'pump', baselineMinutes: 30 },
  sensors: [
    { key: 'temperature', label: 'Temperature', unit: '°C', digits: 1, address: { nodeId: 'ns=1;s={prefix}.Temperature' }, limitOp: '>', limitValue: 80, limitClear: 75 },
    { key: 'vibration', label: 'Vibration', unit: 'mm/s', digits: 2, address: { nodeId: 'ns=1;s={prefix}.Vibration' } },
  ],
};

export const opcConnection: Connection = {
  id: 7,
  name: 'Simulator',
  kind: 'opcua',
  config: { endpoint: 'opc.tcp://localhost:4840/UA/PredictTwin' },
  enabled: true,
  address: 'opc.tcp://localhost:4840/UA/PredictTwin',
};

export function machineConfig(over: Partial<MachineConfig> = {}): MachineConfig {
  return {
    id: 5,
    name: 'M5',
    location: null,
    description: null,
    profile: 'pump',
    twin: 'pump',
    twinSpec: null,
    enabled: true,
    simulated: false,
    opcPrefix: 'M5',
    connectionId: 7,
    sensors: [],
    ...over,
  };
}
