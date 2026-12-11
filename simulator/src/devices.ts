/**
 * Device emulator: a sensor PCB, a laser distance sensor and an ultrasonic level sensor on one OPC UA server
 * (default :4843).
 *
 *   npm --prefix simulator run sim:devices
 *
 * PCB1 – custom sensor board (MCU + 3.3 V regulator) with an environmental sensor attached over I2C
 *   ns=1;s=PCB1.BoardTemp   °C     board temperature near the regulator
 *   ns=1;s=PCB1.RailVolts   V      3.3 V rail
 *   ns=1;s=PCB1.Current     mA     board supply current
 *   ns=1;s=PCB1.Ripple      mV     rail ripple (peak-peak)
 *   ns=1;s=PCB1.SensorTemp  °C     attached sensor: ambient temperature
 *   ns=1;s=PCB1.Humidity    %RH    attached sensor: relative humidity
 *   ns=1;s=PCB1.I2cErrors   1/min  bus errors talking to the attached sensor
 *   Sim.RegulatorOk / Sim.SensorOk (Boolean, writable)
 *
 * LASER1 – fixed laser distance sensor aimed at a target 500 mm away
 *   ns=1;s=LASER1.Distance     mm     measured distance
 *   ns=1;s=LASER1.Signal       %      return signal strength
 *   ns=1;s=LASER1.Noise        mm     distance noise (std dev)
 *   ns=1;s=LASER1.LaserTemp    °C     laser diode temperature
 *   ns=1;s=LASER1.LaserPower   %      optical output vs. new
 *   ns=1;s=LASER1.SupplyVolts  V      24 V supply
 *   Sim.LensClean / Sim.LaserOk (Boolean, writable)
 *
 * LEVEL1 – ultrasonic level sensor on top of a 2 m tank that fills and drains in a ~6-minute cycle
 *   ns=1;s=LEVEL1.Level           %      tank level (0 = empty, 100 = full)
 *   ns=1;s=LEVEL1.Distance        mm     transducer face to liquid surface
 *   ns=1;s=LEVEL1.Echo            %      echo strength
 *   ns=1;s=LEVEL1.Noise           mm     distance noise (std dev)
 *   ns=1;s=LEVEL1.Ringdown        ms     transducer ring-down time after each pulse
 *   ns=1;s=LEVEL1.TransducerTemp  °C     transducer temperature (used for speed-of-sound compensation)
 *   ns=1;s=LEVEL1.SupplyVolts     V      24 V supply
 *   Sim.FaceClean / Sim.TransducerOk (Boolean, writable)
 *
 * Faults develop gradually (a few minutes) after a knob is switched off, so the model can warn
 * before the plant limits trip; switching the knob back on recovers within ~10 s.
 */
import { DataType, OPCUAServer, StatusCodes, Variant, type Namespace, type UAObject, type UAVariable } from 'node-opcua';
import { serverSecurity } from './security';

const PORT = Number(process.env.DEVICES_PORT ?? 4843);
const TICK_MS = Number(process.env.TICK_MS ?? 1000);
/** Seconds for a fault to fully develop. */
const FAULT_S = Number(process.env.FAULT_SECONDS ?? 240);

function gauss(sd: number): number {
  let u = 0;
  while (u === 0) u = Math.random();
  return sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random());
}

/** 0 = healthy … 1 = fully failed; creeps towards its target. */
class Fault {
  level = 0;
  ok = true;
  step(dt: number) {
    if (this.ok) this.level = Math.max(0, this.level - dt / 10);
    else this.level = Math.min(1, this.level + dt / FAULT_S);
  }
  /** Ease-in: small at first, accelerating (like real wear). */
  get v() {
    return this.level * this.level;
  }
}

interface Device {
  name: string;
  description: string;
  outputs: string[];
  knobs: Record<string, Fault>;
  step(dt: number, t: number): Record<string, number>;
}

function pcb(name: string): Device {
  const regulator = new Fault();
  const sensor = new Fault();
  let boardTemp = 34;
  return {
    name,
    description: 'Sensor PCB: MCU + 3.3 V regulator with an I2C environmental sensor attached',
    outputs: ['BoardTemp', 'RailVolts', 'Current', 'Ripple', 'SensorTemp', 'Humidity', 'I2cErrors'],
    knobs: { RegulatorOk: regulator, SensorOk: sensor },
    step(dt, t) {
      regulator.step(dt);
      sensor.step(dt);
      const r = regulator.v;
      const s = sensor.v;
      const burst = Math.sin(t / 7) > 0.85 ? 35 : 0; // radio bursts
      const current = 84 + burst + 60 * r + gauss(2);
      const ss = 27 + 0.08 * current + 22 * r;
      boardTemp += (ss - boardTemp) / 40;
      const ambient = 23 + 1.5 * Math.sin(t / 600);
      return {
        BoardTemp: boardTemp + gauss(0.15),
        RailVolts: 3.3 - 0.28 * r - 0.0004 * burst + gauss(0.004),
        Current: current,
        Ripple: 12 + 70 * r + gauss(1.2),
        SensorTemp: ambient + gauss(0.05) + (s > 0.05 ? gauss(4 * s) : 0),
        Humidity: Math.min(100, Math.max(0, 45 + 4 * Math.sin(t / 900) + gauss(0.3) + (s > 0.05 ? gauss(12 * s) : 0))),
        I2cErrors: Math.max(0, Math.round(40 * s + gauss(0.4 + 6 * s))),
      };
    },
  };
}

function laser(name: string): Device {
  const lens = new Fault();
  const diode = new Fault();
  let laserTemp = 33;
  return {
    name,
    description: 'Fixed laser distance sensor (time-of-flight) aimed at a target 500 mm away',
    outputs: ['Distance', 'Signal', 'Noise', 'LaserTemp', 'LaserPower', 'SupplyVolts'],
    knobs: { LensClean: lens, LaserOk: diode },
    step(dt) {
      lens.step(dt);
      diode.step(dt);
      const l = lens.v;
      const d = diode.v;
      const power = 100 - 32 * d + gauss(0.4); // ageing diode emits less light
      const signal = Math.min(100, Math.max(0, (92 - 50 * l) * (power / 100) + gauss(0.7)));
      const noise = 0.2 + 2.6 * l + 0.8 * d + Math.abs(gauss(0.03)); // weak return = noisy distance
      laserTemp += (33 + 12 * d + 2 * l - laserTemp) / 60; // ageing diode runs hotter for the same output
      return {
        Distance: 500 + gauss(noise),
        Signal: signal,
        Noise: noise,
        LaserTemp: laserTemp + gauss(0.1),
        LaserPower: power,
        SupplyVolts: 24 + gauss(0.03),
      };
    },
  };
}

function level(name: string): Device {
  const face = new Fault(); // condensation / foam build-up on the transducer face
  const piezo = new Fault(); // ageing piezo element
  const HEIGHT = 2000; // mm, transducer face to tank floor
  const BLOCK = 250; // mm, the sensor's blocking distance above the full mark
  let temp = 24;
  return {
    name,
    description: 'Ultrasonic level sensor on top of a 2 m process tank (fill / drain cycle)',
    outputs: ['Level', 'Distance', 'Echo', 'Noise', 'Ringdown', 'TransducerTemp', 'SupplyVolts'],
    knobs: { FaceClean: face, TransducerOk: piezo },
    step(dt, t) {
      face.step(dt);
      piezo.step(dt);
      const f = face.v;
      const p = piezo.v;
      // process: the tank fills and drains between 20 % and 85 % every ~6 minutes
      const levelTrue = 52.5 + 32.5 * Math.sin((2 * Math.PI * t) / 360);
      const span = HEIGHT - BLOCK;
      const distTrue = BLOCK + span * (1 - levelTrue / 100);
      // echo is a bit weaker from further away; a wet face and an ageing piezo both weaken it
      const echo = Math.min(100, Math.max(0, 90 - 4 * (distTrue / HEIGHT) - 48 * f - 26 * p + gauss(0.8)));
      const noise = 0.6 + 7 * f + 2.2 * p + Math.abs(gauss(0.05));
      const distance = distTrue + gauss(noise);
      temp += (24 + 1.5 * Math.sin(t / 900) - temp) / 60;
      return {
        Level: Math.min(100, Math.max(0, (100 * (HEIGHT - distance)) / span)), // distance = BLOCK + span·(1 − level)
        Distance: distance,
        Echo: echo,
        Noise: noise,
        Ringdown: 1.1 + 1.9 * p + 0.3 * f + gauss(0.02), // an ageing piezo rings longer after each pulse
        TransducerTemp: temp + gauss(0.05),
        SupplyVolts: 24 + gauss(0.03),
      };
    },
  };
}

function expose(ns: Namespace, objects: UAObject, d: Device) {
  const obj = ns.addObject({ organizedBy: objects, browseName: d.name, nodeId: `s=${d.name}`, description: d.description });
  const vars: Record<string, UAVariable> = {};
  for (const o of d.outputs) {
    vars[o] = ns.addVariable({ componentOf: obj, browseName: o, nodeId: `s=${d.name}.${o}`, dataType: 'Double', minimumSamplingInterval: TICK_MS });
  }
  const sim = ns.addObject({ componentOf: obj, browseName: 'Sim', nodeId: `s=${d.name}.Sim`, description: 'Simulation fault switches' });
  for (const [k, f] of Object.entries(d.knobs)) {
    ns.addVariable({
      componentOf: sim,
      browseName: k,
      nodeId: `s=${d.name}.Sim.${k}`,
      dataType: 'Boolean',
      accessLevel: 'CurrentRead | CurrentWrite',
      userAccessLevel: 'CurrentRead | CurrentWrite',
      minimumSamplingInterval: 250,
      value: {
        get: () => new Variant({ dataType: DataType.Boolean, value: f.ok }),
        set: (v: Variant) => {
          f.ok = !!v.value;
          console.log(`[devices] ${d.name}.${k} -> ${f.ok}`);
          return StatusCodes.Good;
        },
      },
    });
  }
  return vars;
}

async function main() {
  const security = serverSecurity('devices');
  const server = new OPCUAServer({
    port: PORT,
    resourcePath: '/UA/PredictTwin',
    buildInfo: { productName: 'PredictTwinDevices', buildNumber: '1', buildDate: new Date() },
    ...security.options,
  });
  await server.initialize();
  const space = server.engine.addressSpace!;
  const ns = space.getOwnNamespace();
  const devices = [pcb('PCB1'), laser('LASER1'), level('LEVEL1')];
  const exposed = devices.map((d) => ({ d, vars: expose(ns, space.rootFolder.objects, d) }));

  let t = 0;
  const tick = () => {
    t += TICK_MS / 1000;
    const now = new Date();
    for (const { d, vars } of exposed) {
      const out = d.step(TICK_MS / 1000, t);
      for (const [k, v] of Object.entries(out)) {
        vars[k].setValueFromSource(new Variant({ dataType: DataType.Double, value: v }), StatusCodes.Good, now);
      }
    }
  };
  tick();
  const timer = setInterval(tick, TICK_MS);
  await server.start();
  console.log(`[devices] OPC UA security: ${security.summary}`);
  console.log(`[devices] OPC UA server at ${server.getEndpointUrl()} — ${devices.map((d) => d.name).join(', ')}`);

  const shutdown = async () => {
    clearInterval(timer);
    await server.shutdown(300);
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error('[devices] fatal', e);
  process.exit(1);
});
