/**
 * Simulated machines exposed on one OPC UA server.
 *
 * For every machine Mx listed in machines.json:
 *   ns=1;s=Mx.Temperature   Double  degC          (read)
 *   ns=1;s=Mx.Vibration     Double  mm/s RMS      (read)
 *   ns=1;s=Mx.Current       Double  A             (read)
 *   ns=1;s=Mx.RPM           Double  rev/min       (read)
 *   ns=1;s=Mx.Mode          String  normal|degrading|failed   (read/write)
 *   ns=1;s=Mx.SpeedFactor   Double  wear time multiplier       (read/write)
 *   ns=1;s=Mx.Reset()       Method  wear -> 0, mode -> normal
 *   ns=1;s=Mx.Sim.Wear      Double  hidden wear w (0..1) - ground truth for
 *                                   ML labelling only, never a model input
 *
 * One tick loop updates every machine; each machine's four sensors share one
 * source timestamp per tick, so a client can merge them into one row per second.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DataType,
  Namespace,
  OPCUAServer,
  StatusCodes,
  UAObject,
  UAVariable,
  Variant,
  VariantArrayType,
  makeEUInformation,
  standardUnits,
} from 'node-opcua';
import { DEMO_SPEED_FACTOR, MachineConfig, MachineSim, Tick, isMode, parseMachines } from './degradation';
import { serverSecurity } from './security';

const PORT = Number(process.env.OPCUA_PORT ?? 4840);
const TICK_MS = Number(process.env.TICK_MS ?? 1000);
const MACHINES_FILE = resolve(process.env.MACHINES_FILE ?? resolve(__dirname, '..', 'machines.json'));
/** Machines added at runtime via Simulator.AddMachine (kept across restarts, not in git). */
const ADDED_FILE = resolve(process.env.ADDED_MACHINES_FILE ?? resolve(__dirname, '..', 'machines.added.json'));

type SensorKey = keyof Omit<Tick, 'wear' | 'mode'>;

interface Exposed {
  sim: MachineSim;
  sensors: Record<SensorKey, UAVariable>;
  last: Tick;
}

function addMachine(ns: Namespace, objects: UAObject, sim: MachineSim): Exposed {
  const name = sim.name;
  const machine = ns.addObject({
    organizedBy: objects,
    browseName: name,
    nodeId: `s=${name}`,
    description: 'Simulated rotating machine (motor + pump) with gradual bearing wear',
  });

  const sensor = (browse: string, unit: ReturnType<typeof makeEUInformation>, low: number, high: number) =>
    ns.addAnalogDataItem({
      componentOf: machine,
      browseName: browse,
      nodeId: `s=${name}.${browse}`,
      dataType: DataType.Double,
      engineeringUnitsRange: { low, high },
      engineeringUnits: unit,
      minimumSamplingInterval: TICK_MS,
    });

  const sensors: Record<SensorKey, UAVariable> = {
    temperature: sensor('Temperature', standardUnits.degree_celsius, 0, 150),
    vibration: sensor('Vibration', makeEUInformation('MMS', 'mm/s', 'millimetre per second (RMS)'), 0, 50),
    current: sensor('Current', standardUnits.ampere, 0, 50),
    rpm: sensor('RPM', makeEUInformation('RPM', 'rpm', 'revolutions per minute'), 0, 3000),
  };

  ns.addVariable({
    componentOf: machine,
    browseName: 'Mode',
    nodeId: `s=${name}.Mode`,
    dataType: 'String',
    accessLevel: 'CurrentRead | CurrentWrite',
    userAccessLevel: 'CurrentRead | CurrentWrite',
    description: 'normal | degrading | failed',
    minimumSamplingInterval: 250,
    value: {
      get: () => new Variant({ dataType: DataType.String, value: sim.mode }),
      set: (variant: Variant) => {
        if (!isMode(variant.value)) return StatusCodes.BadOutOfRange;
        sim.setMode(variant.value);
        console.log(`[sim] ${name} mode -> ${sim.mode}`);
        return StatusCodes.Good;
      },
    },
  });

  ns.addVariable({
    componentOf: machine,
    browseName: 'SpeedFactor',
    nodeId: `s=${name}.SpeedFactor`,
    dataType: 'Double',
    accessLevel: 'CurrentRead | CurrentWrite',
    userAccessLevel: 'CurrentRead | CurrentWrite',
    description: 'Wear-time multiplier; 1 = real time (~6 months to failure)',
    minimumSamplingInterval: 250,
    value: {
      get: () => new Variant({ dataType: DataType.Double, value: sim.speedFactor }),
      set: (variant: Variant) => {
        const v = Number(variant.value);
        if (!Number.isFinite(v) || v <= 0) return StatusCodes.BadOutOfRange;
        sim.speedFactor = v;
        console.log(`[sim] ${name} speedFactor -> ${v}`);
        return StatusCodes.Good;
      },
    },
  });

  // Ground truth that a real machine would not expose. Lives in its own folder
  // so it is obviously not a sensor.
  const simFolder = ns.addObject({
    componentOf: machine,
    browseName: 'Sim',
    nodeId: `s=${name}.Sim`,
    description: 'Simulation ground truth - not part of the machine',
  });
  ns.addVariable({
    componentOf: simFolder,
    browseName: 'Wear',
    nodeId: `s=${name}.Sim.Wear`,
    dataType: 'Double',
    description: 'Hidden wear variable w: 0 = new, 1 = failed (simulation ground truth)',
    minimumSamplingInterval: 250,
    value: { get: () => new Variant({ dataType: DataType.Double, value: sim.wear }) },
  });

  const reset = ns.addMethod(machine, {
    browseName: 'Reset',
    nodeId: `s=${name}.Reset`,
    description: 'Replace the worn part: wear -> 0, mode -> normal',
    inputArguments: [],
    outputArguments: [],
  });
  reset.bindMethod((_inputArguments, _context, callback) => {
    sim.reset();
    console.log(`[sim] ${name} reset: wear -> 0, mode -> normal`);
    callback(null, { statusCode: StatusCodes.Good, outputArguments: [] });
  });

  return { sim, sensors, last: sim.step(0) };
}

function publish(m: Exposed, now: Date): void {
  for (const key of Object.keys(m.sensors) as SensorKey[]) {
    m.sensors[key].setValueFromSource(
      new Variant({ dataType: DataType.Double, arrayType: VariantArrayType.Scalar, value: m.last[key] }),
      StatusCodes.Good,
      now,
    );
  }
}

async function main(): Promise<void> {
  const added: MachineConfig[] = existsSync(ADDED_FILE) ? JSON.parse(readFileSync(ADDED_FILE, 'utf8')) : [];
  const configs = parseMachines([...JSON.parse(readFileSync(MACHINES_FILE, 'utf8')), ...added]);
  const speedFactor = process.env.SPEED_FACTOR ? Number(process.env.SPEED_FACTOR) : undefined;
  const sims = configs.map((c) => new MachineSim(c, { speedFactor }));

  const security = serverSecurity('simulator');
  const server = new OPCUAServer({
    port: PORT,
    resourcePath: '/UA/PredictTwin',
    buildInfo: { productName: 'PredictTwinSimulator', buildNumber: '2', buildDate: new Date() },
    ...security.options,
  });
  await server.initialize();

  const addressSpace = server.engine.addressSpace!;
  const ns = addressSpace.getOwnNamespace();
  const machines = sims.map((sim) => addMachine(ns, addressSpace.rootFolder.objects, sim));

  // Simulator.AddMachine(name, wearRateMultiplier): new simulated pump with the full node set, live.
  const simObj = ns.addObject({
    organizedBy: addressSpace.rootFolder.objects,
    browseName: 'Simulator',
    nodeId: 's=Simulator',
    description: 'Simulator management',
  });
  const addMethod = ns.addMethod(simObj, {
    browseName: 'AddMachine',
    nodeId: 's=Simulator.AddMachine',
    description: 'Add a simulated pump: name (e.g. M4), wear rate multiplier (1 = ~5 min to failure at demo speed)',
    inputArguments: [
      { name: 'name', dataType: DataType.String },
      { name: 'wearRateMultiplier', dataType: DataType.Double },
    ],
    outputArguments: [],
  });
  addMethod.bindMethod((args, _ctx, callback) => {
    try {
      const name = String(args[0].value ?? '');
      const rate = Number(args[1].value) > 0 ? Number(args[1].value) : 1;
      if (machines.some((m) => m.sim.name === name)) {
        callback(null, { statusCode: StatusCodes.Good, outputArguments: [] }); // idempotent
        return;
      }
      const cfg = parseMachines([{ name, seed: Math.floor(Math.random() * 1e6), wearRateMultiplier: rate }])[0];
      const sim = new MachineSim(cfg, { speedFactor });
      const m = addMachine(ns, addressSpace.rootFolder.objects, sim);
      publish(m, new Date());
      machines.push(m);
      added.push(cfg);
      writeFileSync(ADDED_FILE, JSON.stringify(added, null, 2));
      console.log(`[sim] added machine ${name} (wear rate ${rate}x)`);
      callback(null, { statusCode: StatusCodes.Good, outputArguments: [] });
    } catch (e) {
      console.error('[sim] AddMachine failed:', (e as Error).message);
      callback(null, { statusCode: StatusCodes.BadInvalidArgument, outputArguments: [] });
    }
  });

  let ticks = 0;
  const start = new Date();
  for (const m of machines) publish(m, start);

  const timer = setInterval(() => {
    for (const m of machines) {
      m.last = m.sim.step(TICK_MS / 1000);
      publish(m, new Date());
    }
    if (++ticks % 10 === 0) {
      console.log(
        '[sim] ' + machines.map((m) => `${m.sim.name} ${m.last.mode.padEnd(9)} w=${m.last.wear.toFixed(3)}`).join(' | '),
      );
    }
  }, TICK_MS);

  await server.start();
  console.log(`[sim] OPC UA security: ${security.summary}`);
  console.log(`[sim] OPC UA server listening at ${server.getEndpointUrl()}`);
  console.log(
    `[sim] machines ${configs.map((c) => c.name).join(', ')} from ${MACHINES_FILE}; ` +
      `tick=${TICK_MS}ms speedFactor=${sims[0].speedFactor} (demo default ${DEMO_SPEED_FACTOR})`,
  );

  const shutdown = async () => {
    clearInterval(timer);
    console.log('[sim] shutting down');
    await server.shutdown(500);
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[sim] fatal', err);
  process.exit(1);
});
