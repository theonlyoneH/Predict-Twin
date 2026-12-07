/**
 * Predict-Twin Raspberry Pi agent: publishes the Pi's own health over OPC UA.
 *
 *   npm start                              # on the Pi (port 4840, machine PI1)
 *   npm run simulate                       # on any PC: simulated Pi on port 4842
 *   tsx src/agent.ts --machine PI2 --port 4840
 *
 * Address space (s=<machine>.<name>, ns=1), all read-only Doubles/Booleans unless noted:
 *   CpuTemp, CpuLoad, LoadAvg1, CpuFreq, CoreVolts, MemUsed, DiskUsed, Uptime,
 *   UnderVoltage, FreqCapped, Throttled, SoftTempLimit (Boolean),
 *   Annotation (String, writable: label a fault experiment, e.g. "fan unplugged")
 *   Sim.FanOk / Sim.TargetLoad / Sim.UnderVoltage (writable, --simulate only)
 */
import { DataType, OPCUAServer, StatusCodes, Variant } from 'node-opcua';
import { RealPi, SimulatedPi, type PiMetrics } from './metrics';
import { serverSecurity } from './security';

function arg(name: string, dflt?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0) return process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : 'true';
  return process.env[name.toUpperCase().replace(/-/g, '_')] ?? dflt;
}

const SIMULATE = process.argv.includes('--simulate') || process.env.SIMULATE === '1';
const PORT = Number(arg('port', SIMULATE ? '4842' : '4840'));
const MACHINE = arg('machine', 'PI1')!;
const TICK_MS = Number(arg('tick-ms', '1000'));

const VARS: { name: string; key: keyof PiMetrics; type: 'Double' | 'Boolean'; unit: string }[] = [
  { name: 'CpuTemp', key: 'cpuTemp', type: 'Double', unit: '°C' },
  { name: 'CpuLoad', key: 'cpuLoad', type: 'Double', unit: '%' },
  { name: 'LoadAvg1', key: 'loadAvg1', type: 'Double', unit: '' },
  { name: 'LoadAvg5', key: 'loadAvg5', type: 'Double', unit: '' },
  { name: 'CpuFreq', key: 'cpuFreq', type: 'Double', unit: 'MHz' },
  { name: 'CoreVolts', key: 'coreVolts', type: 'Double', unit: 'V' },
  { name: 'MemUsed', key: 'memUsed', type: 'Double', unit: '%' },
  { name: 'DiskUsed', key: 'diskUsed', type: 'Double', unit: '%' },
  { name: 'Uptime', key: 'uptime', type: 'Double', unit: 's' },
  { name: 'UnderVoltage', key: 'underVoltage', type: 'Boolean', unit: '' },
  { name: 'FreqCapped', key: 'freqCapped', type: 'Boolean', unit: '' },
  { name: 'Throttled', key: 'throttled', type: 'Boolean', unit: '' },
  { name: 'SoftTempLimit', key: 'softTempLimit', type: 'Boolean', unit: '' },
];

async function main(): Promise<void> {
  const source = SIMULATE ? new SimulatedPi() : new RealPi();
  const security = serverSecurity('pi-agent');
  const server = new OPCUAServer({
    port: PORT,
    resourcePath: '/UA/PredictTwin',
    buildInfo: { productName: 'PredictTwinPiAgent', buildNumber: '1', buildDate: new Date() },
    ...security.options,
  });
  await server.initialize();
  const ns = server.engine.addressSpace!.getOwnNamespace();
  const obj = ns.addObject({
    organizedBy: server.engine.addressSpace!.rootFolder.objects,
    browseName: MACHINE,
    nodeId: `s=${MACHINE}`,
    description: SIMULATE ? 'Simulated Raspberry Pi 4B' : 'Raspberry Pi health',
  });

  let latest: PiMetrics | null = null;
  const vars = VARS.map((v) => ({
    ...v,
    node: ns.addVariable({
      componentOf: obj,
      browseName: v.name,
      nodeId: `s=${MACHINE}.${v.name}`,
      dataType: v.type,
      description: v.unit ? `unit: ${v.unit}` : undefined,
      minimumSamplingInterval: TICK_MS,
    }),
  }));

  let annotation = '';
  ns.addVariable({
    componentOf: obj,
    browseName: 'Annotation',
    nodeId: `s=${MACHINE}.Annotation`,
    dataType: 'String',
    accessLevel: 'CurrentRead | CurrentWrite',
    userAccessLevel: 'CurrentRead | CurrentWrite',
    value: {
      get: () => new Variant({ dataType: DataType.String, value: annotation }),
      set: (v: Variant) => {
        annotation = String(v.value ?? '');
        console.log(`[pi] annotation: ${annotation || '(cleared)'}`);
        return StatusCodes.Good;
      },
    },
  });

  if (source instanceof SimulatedPi) {
    const sim = ns.addObject({ componentOf: obj, browseName: 'Sim', nodeId: `s=${MACHINE}.Sim`, description: 'Simulation knobs' });
    const knob = (name: string, type: 'Boolean' | 'Double', get: () => boolean | number, set: (v: unknown) => void) =>
      ns.addVariable({
        componentOf: sim,
        browseName: name,
        nodeId: `s=${MACHINE}.Sim.${name}`,
        dataType: type,
        accessLevel: 'CurrentRead | CurrentWrite',
        userAccessLevel: 'CurrentRead | CurrentWrite',
        value: {
          get: () => new Variant({ dataType: type === 'Boolean' ? DataType.Boolean : DataType.Double, value: get() }),
          set: (v: Variant) => {
            set(v.value);
            console.log(`[pi-sim] ${name} -> ${String(v.value)}`);
            return StatusCodes.Good;
          },
        },
      });
    knob('FanOk', 'Boolean', () => source.fanOk, (v) => (source.fanOk = !!v));
    knob('TargetLoad', 'Double', () => source.targetLoad, (v) => (source.targetLoad = Math.min(100, Number(v))));
    knob('UnderVoltage', 'Boolean', () => source.underVoltage, (v) => (source.underVoltage = !!v));
  }

  const tick = async () => {
    try {
      latest = await source.read();
    } catch (e) {
      console.error('[pi] read failed', (e as Error).message);
      return;
    }
    const now = new Date();
    for (const v of vars) {
      const raw = latest[v.key];
      const ok = typeof raw === 'boolean' || Number.isFinite(raw);
      v.node.setValueFromSource(
        new Variant({ dataType: v.type === 'Boolean' ? DataType.Boolean : DataType.Double, value: v.type === 'Boolean' ? !!raw : ok ? raw : 0 }),
        ok ? StatusCodes.Good : StatusCodes.BadNoData,
        now,
      );
    }
  };
  await tick();
  const timer = setInterval(() => void tick(), TICK_MS);
  const log = setInterval(() => {
    if (!latest) return;

    console.log(
      `[pi${SIMULATE ? '-sim' : ''}] T=${latest.cpuTemp.toFixed(1)}°C load=${latest.cpuLoad.toFixed(0)}% ` +
        `clock=${latest.cpuFreq.toFixed(0)}MHz${latest.throttled ? ' THROTTLED' : ''}${latest.underVoltage ? ' UNDER-VOLTAGE' : ''}`,
    );
  }, 15_000);

  await server.start();
  console.log(`[pi] OPC UA security: ${security.summary}`);
  console.log(`[pi] OPC UA agent for ${MACHINE} at ${server.getEndpointUrl()}${SIMULATE ? ' (simulated Pi)' : ''}`);

  const shutdown = async () => {
    clearInterval(timer);
    clearInterval(log);
    await server.shutdown(500);
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[pi] fatal', err);
  process.exit(1);
});
