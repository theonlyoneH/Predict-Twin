/**
 * Degradation model for one simulated machine.
 *
 * One hidden wear variable `w` (0 = new, 1 = failed) drives all four sensors,
 * so they drift *together*. That cross-sensor correlation is what the
 * models pick up before any single sensor crosses its own alarm limit.
 *
 * Every machine uses the same physics; only the seed, wear rate and start
 * state differ (see machines.json).
 *
 * Keep these equations in sync with ml/predict_twin_ml/synthetic.py.
 */

export type Mode = 'normal' | 'degrading' | 'failed';
export const MODES: readonly Mode[] = ['normal', 'degrading', 'failed'];

/** Real-world time for w to go 0 -> 1 at speedFactor = 1 and wearRateMultiplier = 1 (~6 months). */
export const SECONDS_TO_FAILURE_AT_1X = 180 * 24 * 3600;

/** Speed factor that plays the full 6-month wear curve out in ~5 minutes. */
export const DEMO_SPEED_FACTOR = SECONDS_TO_FAILURE_AT_1X / 300;

export interface SensorSnapshot {
  temperature: number; // degC
  vibration: number; // mm/s RMS (ISO 10816-ish: > 7.1 = unacceptable)
  current: number; // A
  rpm: number; // rev/min
}

export interface Tick extends SensorSnapshot {
  wear: number;
  mode: Mode;
}

/** Seedable PRNG (mulberry32): same seed -> same noise sequence. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal sample via Box-Muller. */
export function gauss(mean: number, sd: number, rng: () => number = Math.random): number {
  let u = 0;
  while (u === 0) u = rng();
  const v = rng();
  return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

export function isMode(x: unknown): x is Mode {
  return typeof x === 'string' && (MODES as readonly string[]).includes(x);
}

export interface MachineConfig {
  name: string;
  seed?: number;
  /** Multiplies the wear rate: 1.4 fails 1.4x sooner than 1.0. */
  wearRateMultiplier?: number;
  initialMode?: Mode;
  initialWear?: number;
}

export interface MachineSimOptions {
  rng?: () => number;
  /** Scales all sensor noise; 0 gives the noiseless curves (used by tests). */
  noiseScale?: number;
  speedFactor?: number;
}

export class MachineSim {
  readonly name: string;
  readonly wearRateMultiplier: number;
  private w: number;
  private _mode: Mode;
  private _speedFactor: number;
  private readonly rng: () => number;
  private readonly noiseScale: number;

  constructor(cfg: MachineConfig, opts: MachineSimOptions = {}) {
    this.name = cfg.name;
    this.wearRateMultiplier = cfg.wearRateMultiplier ?? 1;
    if (!(this.wearRateMultiplier > 0)) throw new RangeError(`${cfg.name}: wearRateMultiplier must be > 0`);
    this.w = Math.min(1, Math.max(0, cfg.initialWear ?? 0));
    this._mode = cfg.initialMode ?? 'normal';
    if (!isMode(this._mode)) throw new RangeError(`${cfg.name}: invalid initialMode ${String(this._mode)}`);
    if (this._mode === 'failed') this.w = 1;
    this.rng = opts.rng ?? (cfg.seed != null ? mulberry32(cfg.seed) : Math.random);
    this.noiseScale = opts.noiseScale ?? 1;
    this._speedFactor = opts.speedFactor ?? DEMO_SPEED_FACTOR;
  }

  get wear(): number {
    return this.w;
  }

  get mode(): Mode {
    return this._mode;
  }

  get speedFactor(): number {
    return this._speedFactor;
  }

  set speedFactor(v: number) {
    if (!Number.isFinite(v) || v <= 0) throw new RangeError('speedFactor must be > 0');
    this._speedFactor = v;
  }

  /**
   * normal    -> wear is frozen at its current value (noise only)
   * degrading -> wear grows until it reaches 1, then the machine fails
   * failed    -> wear is pinned at 1
   */
  setMode(m: Mode): void {
    this._mode = m;
    if (m === 'failed') this.w = 1;
  }

  reset(): void {
    this.w = 0;
    this._mode = 'normal';
  }

  step(dtSeconds = 1): Tick {
    if (this._mode === 'degrading') {
      this.w = Math.min(
        1,
        this.w + (dtSeconds / SECONDS_TO_FAILURE_AT_1X) * this._speedFactor * this.wearRateMultiplier,
      );
      if (this.w >= 1) this._mode = 'failed';
    }

    const w = this.w;
    const g = (sd: number) => (this.noiseScale === 0 ? 0 : gauss(0, sd * this.noiseScale, this.rng));
    // A failed machine is not just "very worn": it is also erratic.
    const erratic = this._mode === 'failed' ? 1 : 0;

    return {
      temperature: 55 + 25 * w ** 1.5 + g(0.8) + erratic * Math.abs(g(1.5)),
      vibration: Math.max(0, 1.8 + 6.0 * w ** 2 + g(0.15) + erratic * Math.abs(g(1.0))),
      current: 12 + 3.5 * w + g(0.2) + erratic * g(0.5),
      rpm: 1480 - 40 * w + g(3) - erratic * Math.abs(g(10)),
      wear: w,
      mode: this._mode,
    };
  }
}

/** Validate the parsed machines.json. */
export function parseMachines(raw: unknown): MachineConfig[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('machines file must be a non-empty array');
  const seen = new Set<string>();
  return raw.map((m, i) => {
    if (!m || typeof m.name !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(m.name)) {
      throw new Error(`machines[${i}]: name must be an identifier like "M1"`);
    }
    if (seen.has(m.name)) throw new Error(`machines[${i}]: duplicate name ${m.name}`);
    seen.add(m.name);
    return m as MachineConfig;
  });
}
