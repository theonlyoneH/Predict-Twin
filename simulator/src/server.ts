/**
 * Fake machine "M1" exposed as an OPC UA server.
 *
 *   ns=1;s=M1.Temperature   Double  degC          (read)
 *   ns=1;s=M1.Vibration     Double  mm/s RMS      (read)
 *   ns=1;s=M1.Current       Double  A             (read)
 *   ns=1;s=M1.RPM           Double  rev/min       (read)
 *   ns=1;s=M1.Mode          String  normal|degrading|failed   (read/write)
 *   ns=1;s=M1.SpeedFactor   Double  wear time multiplier       (read/write)
 *   ns=1;s=M1.Reset()       Method  wear -> 0, mode -> normal
 *   ns=1;s=M1.Sim.Wear      Double  hidden wear w (0..1) - ground truth for
 *                                   ML labelling only, never a model input
 *
 * All four sensors are updated together once per tick with the same
 * source timestamp, so a client can merge them into one row per second.
 */
import {
  DataType,
  OPCUAServer,
  StatusCodes,
  UAVariable,
  Variant,
  VariantArrayType,
  makeEUInformation,
  standardUnits,
} from 'node-opcua';
import { DEMO_SPEED_FACTOR, DegradationModel, Tick, isMode } from './degradation';

const PORT = Number(process.env.OPCUA_PORT ?? 4840);
const TICK_MS = Number(process.env.TICK_MS ?? 1000);
const MACHINE = 'M1';

async function main(): Promise<void> {
  const model = new DegradationModel();
  if (process.env.SPEED_FACTOR) model.speedFactor = Number(process.env.SPEED_FACTOR);

  const server = new OPCUAServer({
    port: PORT,
    resourcePath: '/UA/PredictTwin',
    buildInfo: {
      productName: 'PredictTwinSimulator',
      buildNumber: '1',
      buildDate: new Date(),
    },
  });
  await server.initialize();

  const addressSpace = server.engine.addressSpace!;
  const ns = addressSpace.getOwnNamespace();

  const machine = ns.addObject({
    organizedBy: addressSpace.rootFolder.objects,
    browseName: MACHINE,
    nodeId: `s=${MACHINE}`,
    description: 'Simulated rotating machine (motor + pump) with gradual bearing wear',
  });

  const sensor = (name: string, unit: ReturnType<typeof makeEUInformation>, low: number, high: number) =>
    ns.addAnalogDataItem({
      componentOf: machine,
      browseName: name,
      nodeId: `s=${MACHINE}.${name}`,
      dataType: DataType.Double,
      engineeringUnitsRange: { low, high },
      engineeringUnits: unit,
      minimumSamplingInterval: TICK_MS,
    });

  const sensors: Record<keyof Omit<Tick, 'wear' | 'mode'>, UAVariable> = {
    temperature: sensor('Temperature', standardUnits.degree_celsius, 0, 150),
    vibration: sensor('Vibration', makeEUInformation('MMS', 'mm/s', 'millimetre per second (RMS)'), 0, 50),
    current: sensor('Current', standardUnits.ampere, 0, 50),
    rpm: sensor('RPM', makeEUInformation('RPM', 'rpm', 'revolutions per minute'), 0, 3000),
  };

  ns.addVariable({
    componentOf: machine,
    browseName: 'Mode',
    nodeId: `s=${MACHINE}.Mode`,
    dataType: 'String',
    accessLevel: 'CurrentRead | CurrentWrite',
    userAccessLevel: 'CurrentRead | CurrentWrite',
    description: 'normal | degrading | failed',
    minimumSamplingInterval: 250,
    value: {
      get: () => new Variant({ dataType: DataType.String, value: model.mode }),
      set: (variant: Variant) => {
        if (!isMode(variant.value)) return StatusCodes.BadOutOfRange;
        model.setMode(variant.value);
        console.log(`[sim] mode -> ${model.mode}`);
        return StatusCodes.Good;
      },
    },
  });

  ns.addVariable({
    componentOf: machine,
    browseName: 'SpeedFactor',
    nodeId: `s=${MACHINE}.SpeedFactor`,
    dataType: 'Double',
    accessLevel: 'CurrentRead | CurrentWrite',
    userAccessLevel: 'CurrentRead | CurrentWrite',
    description: 'Wear-time multiplier; 1 = real time (~6 months to failure)',
    minimumSamplingInterval: 250,
    value: {
      get: () => new Variant({ dataType: DataType.Double, value: model.speedFactor }),
      set: (variant: Variant) => {
        const v = Number(variant.value);
        if (!Number.isFinite(v) || v <= 0) return StatusCodes.BadOutOfRange;
        model.speedFactor = v;
        console.log(`[sim] speedFactor -> ${v}`);
        return StatusCodes.Good;
      },
    },
  });

  // Ground truth that a real machine would not expose. Lives in its own folder
  // so it is obviously not a sensor.
  const simFolder = ns.addObject({
    componentOf: machine,
    browseName: 'Sim',
    nodeId: `s=${MACHINE}.Sim`,
    description: 'Simulation ground truth - not part of the machine',
  });
  ns.addVariable({
    componentOf: simFolder,
    browseName: 'Wear',
    nodeId: `s=${MACHINE}.Sim.Wear`,
    dataType: 'Double',
    description: 'Hidden wear variable w: 0 = new, 1 = failed (simulation ground truth)',
    minimumSamplingInterval: 250,
    value: { get: () => new Variant({ dataType: DataType.Double, value: model.wear }) },
  });

  const reset = ns.addMethod(machine, {
    browseName: 'Reset',
    nodeId: `s=${MACHINE}.Reset`,
    description: 'Replace the worn part: wear -> 0, mode -> normal',
    inputArguments: [],
    outputArguments: [],
  });
  reset.bindMethod((_inputArguments, _context, callback) => {
    model.reset();
    console.log('[sim] reset: wear -> 0, mode -> normal');
    callback(null, { statusCode: StatusCodes.Good, outputArguments: [] });
  });

  let ticks = 0;
  let last: Tick = model.step(0);
  const publish = (t: Tick) => {
    const now = new Date();
    for (const key of Object.keys(sensors) as (keyof typeof sensors)[]) {
      sensors[key].setValueFromSource(
        new Variant({ dataType: DataType.Double, arrayType: VariantArrayType.Scalar, value: t[key] }),
        StatusCodes.Good,
        now,
      );
    }
  };
  publish(last);

  const timer = setInterval(() => {
    last = model.step(TICK_MS / 1000);
    publish(last);
    if (++ticks % 10 === 0) {
      console.log(
        `[sim] mode=${last.mode.padEnd(9)} w=${last.wear.toFixed(3)} ` +
          `T=${last.temperature.toFixed(1)}C V=${last.vibration.toFixed(2)}mm/s ` +
          `I=${last.current.toFixed(2)}A RPM=${last.rpm.toFixed(0)}`,
      );
    }
  }, TICK_MS);

  await server.start();
  const endpoint = server.getEndpointUrl();
  console.log(`[sim] OPC UA server listening at ${endpoint}`);
  console.log(`[sim] tick=${TICK_MS}ms speedFactor=${model.speedFactor} (demo default ${DEMO_SPEED_FACTOR})`);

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
