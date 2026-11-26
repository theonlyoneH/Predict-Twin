/**
 * Emulator of an ifm IO-Link master with two sensors, for testing Predict-Twin's
 * Modbus TCP and IoT Core connections without hardware.
 *
 *   npm run sim:ifm        # Modbus TCP on :5020 (AL1342-style), IoT Core JSON on http://localhost:8081
 *
 * Port 1: vibration sensor (VVB001-style): v-RMS, a-Peak, a-RMS, sensor temperature
 * Port 2: process temperature sensor
 * A hidden bearing wear w (0..1) drives port 1. Control it over HTTP:
 *   GET  /sim                       -> { wear, degrading, minutesToFailure }
 *   POST /sim {"degrading": true}   -> start wearing (default ~6 min to failure)
 *   POST /sim {"reset": true}       -> new bearing
 *
 * Register / bit layout (matches backend/profiles/ifm-al1342.json and ifm-iotcore.json):
 *   Modbus holding registers, port n process data at (n-1)*32:
 *     0 v_rms*10 (uint16)  1 a_peak*10 (uint16)  2 a_rms*10 (uint16)  3 sensor_temp*10 (int16)
 *     32 process_temp*10 (int16)
 *   IoT Core pdin port 1 (8 bytes, hex): bits 48-63 v_rms*10, 32-47 a_peak*10, 16-31 sensor_temp*10 (signed), 0-15 a_rms*10
 *   IoT Core pdin port 2 (2 bytes): bits 2-15 process_temp*10 (14-bit signed), bits 0-1 status
 * This is an example layout for testing, not the documented register map of a specific device.
 */
import http from 'node:http';
import { ServerTCP } from 'modbus-serial';

const MODBUS_PORT = Number(process.env.MODBUS_PORT ?? 5020);
const HTTP_PORT = Number(process.env.IOTCORE_PORT ?? 8081);
const MINUTES_TO_FAILURE = Number(process.env.MINUTES_TO_FAILURE ?? 6);

let wear = 0;
let degrading = false;
let t = 0;
const g = (sd: number) => {
  let u = 0;
  while (u === 0) u = Math.random();
  return sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random());
};

interface Values {
  v_rms: number;
  a_peak: number;
  a_rms: number;
  sensor_temp: number;
  process_temp: number;
}
let cur: Values = step();

function step(): Values {
  t++;
  if (degrading) wear = Math.min(1, wear + 1 / (MINUTES_TO_FAILURE * 60));
  const daily = Math.sin((t / 600) * Math.PI); // slow process variation
  return {
    v_rms: Math.max(0, 1.2 + 6 * wear ** 2 + g(0.08)),
    a_peak: Math.max(0, 8 + 40 * wear ** 1.5 + g(0.6)),
    a_rms: Math.max(0, 2 + 10 * wear + g(0.15)),
    sensor_temp: 35 + 15 * wear + 0.8 * daily + g(0.2),
    process_temp: 60 + 1.5 * daily + 5 * wear + g(0.3),
  };
}
setInterval(() => {
  cur = step();
}, 1000);

const u16 = (v: number) => Math.max(0, Math.min(0xffff, Math.round(v)));
const i16 = (v: number) => (Math.max(-32768, Math.min(32767, Math.round(v))) + 0x10000) & 0xffff;

function holding(addr: number): number {
  switch (addr) {
    case 0:
      return u16(cur.v_rms * 10);
    case 1:
      return u16(cur.a_peak * 10);
    case 2:
      return u16(cur.a_rms * 10);
    case 3:
      return i16(cur.sensor_temp * 10);
    case 32:
      return i16(cur.process_temp * 10);
    default:
      return 0;
  }
}

function pdin(port: number): string | null {
  const hex = (v: number, bytes: number) => v.toString(16).toUpperCase().padStart(bytes * 2, '0');
  if (port === 1) return hex(u16(cur.v_rms * 10), 2) + hex(u16(cur.a_peak * 10), 2) + hex(i16(cur.sensor_temp * 10), 2) + hex(u16(cur.a_rms * 10), 2);
  if (port === 2) {
    const v14 = (Math.round(cur.process_temp * 10) + 0x4000) & 0x3fff;
    return hex((v14 << 2) | 0b00, 2);
  }
  return null;
}

// ---- Modbus TCP ---------------------------------------------------------------------------
new ServerTCP(
  {
    getHoldingRegister: (addr: number) => holding(addr),
    getInputRegister: (addr: number) => holding(addr),
    getCoil: () => false,
    getDiscreteInput: () => false,
    setRegister: () => undefined,
    setCoil: () => undefined,
  },
  { host: '0.0.0.0', port: MODBUS_PORT, unitID: 1, debug: false },
).on('error' as never, (err: Error | null) => err && console.error('[ifm] modbus error', err.message));

// ---- IoT Core JSON + sim control ------------------------------------------------------------
http
  .createServer((req, res) => {
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        return send(400, { code: 400, error: 'bad JSON' });
      }
      if (req.url?.startsWith('/sim')) {
        if (req.method === 'POST') {
          if (body.reset) {
            wear = 0;
            degrading = false;
          }
          if (typeof body.degrading === 'boolean') degrading = body.degrading;
          console.log(`[ifm] sim: wear=${wear.toFixed(2)} degrading=${degrading}`);
        }
        return send(200, { wear, degrading, minutesToFailure: MINUTES_TO_FAILURE, values: cur });
      }
      // ifm IoT Core: POST / {"code":"request","cid":1,"adr":"/getdatamulti","data":{"datatosend":[...]}}
      const m = /\/iolinkmaster\/port\[(\d+)\]\/iolinkdevice\/pdin(\/getdata)?$/.exec(req.url ?? '');
      if (req.method === 'GET' && m) {
        const d = pdin(Number(m[1]));
        return send(200, d ? { cid: -1, code: 200, data: { value: d } } : { cid: -1, code: 503 });
      }
      if (req.method === 'POST' && body.adr === '/getdatamulti') {
        const list = ((body.data as { datatosend?: string[] })?.datatosend ?? []) as string[];
        const data: Record<string, { code: number; data?: string }> = {};
        for (const adr of list) {
          const pm = /port\[(\d+)\]\/iolinkdevice\/pdin$/.exec(adr);
          const d = pm ? pdin(Number(pm[1])) : null;
          data[adr] = d ? { code: 200, data: d } : { code: 503 };
        }
        return send(200, { cid: body.cid ?? 1, code: 200, data });
      }
      return send(404, { code: 404, error: 'unknown request' });
    });
  })
  .listen(HTTP_PORT, () => {
    console.log(`[ifm] IO-Link master emulator: Modbus TCP on :${MODBUS_PORT}, IoT Core JSON on http://localhost:${HTTP_PORT}`);
    console.log(`[ifm] wear it: curl -X POST localhost:${HTTP_PORT}/sim -d "{\\"degrading\\":true}"`);
  });

setInterval(() => {
  console.log(
    `[ifm] w=${wear.toFixed(2)}${degrading ? ' (degrading)' : ''} v_rms=${cur.v_rms.toFixed(2)} mm/s a_peak=${cur.a_peak.toFixed(1)} T=${cur.sensor_temp.toFixed(1)}°C proc=${cur.process_temp.toFixed(1)}°C`,
  );
}, 30_000);
