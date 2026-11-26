/**
 * Raspberry Pi 4B health metrics: real readers (sysfs, /proc, vcgencmd) and a
 * simulated Pi (thermal model) for demos without the board.
 */
import { execFile } from 'node:child_process';
import { readFileSync, statfsSync } from 'node:fs';
import os from 'node:os';

export interface PiMetrics {
  cpuTemp: number; // °C
  cpuLoad: number; // % over the last tick, all cores
  loadAvg1: number;
  loadAvg5: number;
  cpuFreq: number; // MHz
  coreVolts: number; // V
  memUsed: number; // %
  diskUsed: number; // %
  uptime: number; // s
  underVoltage: boolean; // get_throttled bit 0
  freqCapped: boolean; // bit 1
  throttled: boolean; // bit 2
  softTempLimit: boolean; // bit 3
}

/** Decode `vcgencmd get_throttled` ("throttled=0x50005") into the "now" flags. */
export function decodeThrottled(out: string): Pick<PiMetrics, 'underVoltage' | 'freqCapped' | 'throttled' | 'softTempLimit'> {
  const m = /0x([0-9a-f]+)/i.exec(out);
  const v = m ? parseInt(m[1], 16) : 0;
  return { underVoltage: !!(v & 0x1), freqCapped: !!(v & 0x2), throttled: !!(v & 0x4), softTempLimit: !!(v & 0x8) };
}

/** `vcgencmd measure_volts core` -> "volt=0.8500V" -> 0.85 */
export function parseVolts(out: string): number | null {
  const m = /volt=([\d.]+)V/.exec(out);
  return m ? Number(m[1]) : null;
}

/** MemAvailable-based usage from /proc/meminfo text. */
export function memUsedFromMeminfo(text: string): number | null {
  const kb = (k: string) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(text)?.[1]);
  const total = kb('MemTotal');
  const avail = kb('MemAvailable');
  return total > 0 && Number.isFinite(avail) ? (100 * (total - avail)) / total : null;
}

function vcgencmd(args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile('vcgencmd', args, { timeout: 800 }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });
}

function readNum(path: string, div = 1): number | null {
  try {
    const v = Number(readFileSync(path, 'utf8').trim());
    return Number.isFinite(v) ? v / div : null;
  } catch {
    return null;
  }
}

/** Reads the real board. CPU load is measured between consecutive calls. */
export class RealPi {
  private prev = os.cpus().map((c) => c.times);
  private throttledCache = { underVoltage: false, freqCapped: false, throttled: false, softTempLimit: false };
  private voltsCache = 0;
  private tick = 0;

  async read(): Promise<PiMetrics> {
    const cur = os.cpus().map((c) => c.times);
    let busy = 0;
    let total = 0;
    cur.forEach((t, i) => {
      const p = this.prev[i] ?? t;
      const d = (k: keyof typeof t) => t[k] - p[k];
      const all = d('user') + d('nice') + d('sys') + d('idle') + d('irq');
      busy += all - d('idle');
      total += all;
    });
    this.prev = cur;
    // vcgencmd is cheap but not free: throttle flags every tick, volts every 5 s.
    const thr = await vcgencmd(['get_throttled']);
    if (thr) this.throttledCache = decodeThrottled(thr);
    if (this.tick++ % 5 === 0) this.voltsCache = parseVolts(await vcgencmd(['measure_volts', 'core'])) ?? this.voltsCache;
    let disk = 0;
    try {
      const s = statfsSync('/');
      disk = (100 * (s.blocks - s.bfree)) / s.blocks;
    } catch {
      /* not available */
    }
    let mem = 100 * (1 - os.freemem() / os.totalmem());
    try {
      mem = memUsedFromMeminfo(readFileSync('/proc/meminfo', 'utf8')) ?? mem;
    } catch {
      /* not Linux */
    }
    return {
      cpuTemp: readNum('/sys/class/thermal/thermal_zone0/temp', 1000) ?? NaN,
      cpuLoad: total > 0 ? (100 * busy) / total : 0,
      loadAvg1: os.loadavg()[0],
      loadAvg5: os.loadavg()[1],
      cpuFreq: readNum('/sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq', 1000) ?? NaN,
      coreVolts: this.voltsCache,
      memUsed: mem,
      diskUsed: disk,
      uptime: os.uptime(),
      ...this.throttledCache,
    };
  }
}

/**
 * Simulated Pi 4B: first-order thermal model. Steady-state temperature
 * = ambient + R_th * power(load); a broken fan raises R_th, so the Pi runs
 * hotter *for the same load*. Firmware behaviour: soft limit at 80 °C caps the
 * clock, 85 °C throttles hard. Knobs: fanOk, targetLoad (-1 = automatic cycle), underVoltage.
 */
export class SimulatedPi {
  fanOk = true;
  targetLoad = -1;
  underVoltage = false;
  private temp = 45;
  private load = 5;
  private load1 = 0.2;
  private load5 = 0.2;
  private t = 0;
  private readonly start = Date.now();

  constructor(private readonly rng: () => number = Math.random) {}

  private gauss(sd: number) {
    let u = 0;
    while (u === 0) u = this.rng();
    return sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * this.rng());
  }

  /** Automatic load profile: 0 / 25 / 50 / 75 / 100 % for 2 minutes each, repeating. */
  private autoLoad(): number {
    const steps = [3, 25, 50, 75, 100, 50];
    return steps[Math.floor(this.t / 120) % steps.length];
  }

  async read(): Promise<PiMetrics> {
    this.t += 1;
    const target = this.targetLoad >= 0 ? this.targetLoad : this.autoLoad();
    this.load += (target - this.load) * 0.5 + this.gauss(3);
    this.load = Math.min(100, Math.max(0, this.load));
    this.load1 += ((this.load / 100) * 4 - this.load1) / 60; // 1-min load average, 4 cores
    this.load5 += ((this.load / 100) * 4 - this.load5) / 300; // 5-min load average
    const capped = this.temp >= 80;
    const throttled = this.temp >= 85 || this.underVoltage;
    const freq = throttled ? 600 : capped ? 1000 : this.load > 15 ? 1500 : 600;
    const power = 2.7 + 3.6 * (this.load / 100) * (freq / 1500); // W
    const rth = this.fanOk ? 6.2 : 11.5; // °C per W
    const ss = 25 + rth * power;
    this.temp += (ss - this.temp) / 150; // ~150 s thermal time constant (SoC + heatsink mass)
    return {
      cpuTemp: Math.round((this.temp + this.gauss(0.2)) * 10) / 10, // sensor noise; firmware reports 0.1 °C steps
      cpuLoad: this.load,
      loadAvg1: this.load1,
      loadAvg5: this.load5,
      cpuFreq: freq + this.gauss(1),
      coreVolts: this.underVoltage ? 0.78 + this.gauss(0.005) : 0.85 + this.gauss(0.002),
      memUsed: 31 + 4 * (this.load / 100) + this.gauss(0.3),
      diskUsed: 42.0,
      uptime: (Date.now() - this.start) / 1000,
      underVoltage: this.underVoltage,
      freqCapped: capped,
      throttled,
      softTempLimit: this.temp >= 80,
    };
  }
}
