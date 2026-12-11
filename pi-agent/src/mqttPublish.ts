/**
 * Publishes this Raspberry Pi's real state over MQTT for Predict-Twin's Pi lab page (/pi-lab).
 *
 *   npm run mqtt -- --url mqtt://<laptop-ip>:1883 [--id raspberrypi] [--prefix pi] [--interval 1000] [--user u --password p]
 *
 * Topics (retained = no):
 *   <prefix>/<id>/state      JSON: cpu_temp, cpu_load, cpu_freq, load_1m, load_5m, core_volts, mem_used, disk_used, uptime,
 *                            throttle flags, ifaces[], usb[], procs[]   (every --interval)
 *   <prefix>/<id>/cpu_temp   plain number, likewise cpu_load, cpu_freq, mem_used
 *
 * Sources: sysfs /proc vcgencmd (via RealPi), /sys/class/net + /proc/net/wireless, /sys/bus/usb/devices, `ps`.
 */
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mqtt from 'mqtt';
import { RealPi } from './metrics';

function arg(name: string, dflt?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  return process.env[`PI_MQTT_${name.toUpperCase()}`] ?? dflt;
}

const URL_ = arg('url', 'mqtt://localhost:1883')!;
const ID = arg('id', os.hostname())!;
const PREFIX = arg('prefix', 'pi')!;
const INTERVAL = Math.max(250, Number(arg('interval', '1000')));
const BASE = `${PREFIX}/${ID}`;
/** "Raspberry Pi 4 Model B Rev 1.4" (null off a Pi). */
const BOARD = (() => {
  try {
    return readFileSync('/proc/device-tree/model', 'utf8').replace(/\0/g, '').trim() || null;
  } catch {
    return null;
  }
})();

const read = (p: string): string | null => {
  try {
    return readFileSync(p, 'utf8').trim();
  } catch {
    return null;
  }
};

export interface Iface { name: string; driver: string | null; state: string; mac: string | null; ip: string | null; wireless: boolean; signal_dbm: number | null }
export interface UsbDev { port: string; bus: number | null; vendor: string | null; product_id: string | null; manufacturer: string | null; product: string | null; speed_mbps: number | null; hub: boolean }
export interface Proc { pid: number; user: string; cpu: number; mem: number; cmd: string }

/** "wlan0: 0000   54.  -56.  -256  ..." -> { wlan0: -56 } */
export function parseWireless(text: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const line of text.split('\n').slice(2)) {
    const m = /^\s*([^:\s]+):\s+\S+\s+\S+\s+(-?[\d.]+)/.exec(line);
    if (m) out[m[1]] = Number(m[2]);
  }
  return out;
}

function ifaces(): Iface[] {
  let names: string[] = [];
  try {
    names = readdirSync('/sys/class/net');
  } catch {
    return [];
  }
  const sig = parseWireless(read('/proc/net/wireless') ?? '');
  const nets = os.networkInterfaces();
  return names.sort().map((name) => {
    let driver: string | null = null;
    try {
      driver = path.basename(readlinkSync(`/sys/class/net/${name}/device/driver`));
    } catch {
      /* virtual interface (lo, docker0) */
    }
    return {
      name,
      driver,
      state: (read(`/sys/class/net/${name}/operstate`) ?? 'unknown').toUpperCase(),
      mac: read(`/sys/class/net/${name}/address`),
      ip: nets[name]?.find((a) => a.family === 'IPv4')?.address ?? null,
      wireless: existsSync(`/sys/class/net/${name}/wireless`),
      signal_dbm: sig[name] ?? null,
    };
  });
}

function usb(): UsbDev[] {
  let entries: string[] = [];
  try {
    entries = readdirSync('/sys/bus/usb/devices');
  } catch {
    return [];
  }
  return entries
    .filter((e) => /^\d+-[\d.]+$/.test(e)) // devices on a port (skip root hubs usbN and interfaces N-N:1.0)
    .sort()
    .map((port) => {
      const d = `/sys/bus/usb/devices/${port}`;
      const n = (f: string) => {
        const v = Number(read(`${d}/${f}`));
        return Number.isFinite(v) ? v : null;
      };
      return {
        port,
        bus: n('busnum'),
        vendor: read(`${d}/idVendor`),
        product_id: read(`${d}/idProduct`),
        manufacturer: read(`${d}/manufacturer`),
        product: read(`${d}/product`),
        speed_mbps: n('speed'),
        hub: read(`${d}/bDeviceClass`) === '09',
      };
    });
}

/** `ps -eo pid,user,pcpu,pmem,args --sort=-pcpu` lines -> top processes. */
export function parsePs(text: string, limit = 12): Proc[] {
  return text
    .split('\n')
    .map((l) => /^\s*(\d+)\s+(\S+)\s+([\d.]+)\s+([\d.]+)\s+(.*)$/.exec(l))
    .filter((m): m is RegExpExecArray => !!m)
    .slice(0, limit)
    .map((m) => ({ pid: Number(m[1]), user: m[2], cpu: Number(m[3]), mem: Number(m[4]), cmd: m[5].slice(0, 160) }));
}

function procs(): Promise<Proc[]> {
  return new Promise((resolve) => {
    execFile('ps', ['-eo', 'pid,user,pcpu,pmem,args', '--sort=-pcpu', '--no-headers'], { timeout: 2000, maxBuffer: 1 << 20 }, (err, out) =>
      resolve(err ? [] : parsePs(String(out))),
    );
  });
}

/** Where each field comes from on the Pi (shown on the page next to the data). */
const SOURCES: Record<string, string> = {
  cpu_temp: '/sys/class/thermal/thermal_zone0/temp',
  cpu_load: '/proc/stat (all cores)',
  cpu_freq: '/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq',
  mem_used: '/proc/meminfo',
  disk_used: 'statfs /',
  core_volts: 'vcgencmd measure_volts core',
  flags: 'vcgencmd get_throttled',
  uptime: '/proc/uptime',
  ifaces: '/sys/class/net, /proc/net/wireless',
  usb: '/sys/bus/usb/devices',
  procs: 'ps -eo pid,user,pcpu,pmem,args --sort=-pcpu',
};

async function main(): Promise<void> {
  const pi = new RealPi();
  const client = mqtt.connect(URL_, {
    username: arg('user') || undefined,
    password: arg('password') || undefined,
    reconnectPeriod: 3000,
    clientId: `pi-${ID}-${Math.random().toString(16).slice(2, 8)}`,
  });
  if (!BOARD?.startsWith('Raspberry Pi 4')) console.warn(`[mqtt] board is ${BOARD ?? 'unknown'}, not a Raspberry Pi 4: the page will flag it`);
  client.on('connect', () => console.log(`[mqtt] connected to ${URL_}, publishing ${BASE}/state every ${INTERVAL} ms`));
  client.on('error', (e) => console.error('[mqtt]', e.message));

  let top: Proc[] = [];
  let n = 0;
  const num = (v: number) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null);
  const tick = async () => {
    const m = await pi.read();
    if (n++ % 5 === 0) top = await procs(); // processes every ~5 ticks
    const state = {
      host: ID,
      board: BOARD,
      ts: new Date().toISOString(),
      cpu_temp: num(m.cpuTemp),
      cpu_load: num(m.cpuLoad),
      cpu_freq: num(m.cpuFreq),
      load_1m: num(m.loadAvg1),
      load_5m: num(m.loadAvg5),
      core_volts: num(m.coreVolts),
      mem_used: num(m.memUsed),
      disk_used: num(m.diskUsed),
      uptime: Math.round(m.uptime),
      under_voltage: m.underVoltage,
      freq_capped: m.freqCapped,
      throttled: m.throttled,
      soft_temp_limit: m.softTempLimit,
      sources: SOURCES,
      ifaces: ifaces(),
      usb: usb(),
      procs: top,
    };
    if (!client.connected) return;
    client.publish(`${BASE}/state`, JSON.stringify(state));
    for (const k of ['cpu_temp', 'cpu_load', 'cpu_freq', 'mem_used'] as const) if (state[k] != null) client.publish(`${BASE}/${k}`, String(state[k]));
    if (n % 15 === 1) console.log(`[mqtt] T=${state.cpu_temp ?? '—'}°C load=${state.cpu_load?.toFixed(0) ?? '—'}% usb=${state.usb.length} ifaces=${state.ifaces.map((i) => i.name).join(',')}`);
  };
  const timer = setInterval(() => void tick().catch((e) => console.error('[mqtt] read failed', (e as Error).message)), INTERVAL);
  const stop = () => {
    clearInterval(timer);
    client.end(false, {}, () => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (process.argv[1] && /mqttPublish/.test(process.argv[1])) void main();
