/**
 * Degradation model for the simulated machine.
 *
 * One hidden wear variable `w` (0 = new, 1 = failed) drives all four sensors,
 * so they drift *together*. That cross-sensor correlation is what the
 * Isolation Forest is meant to pick up before any single sensor crosses
 * its own alarm limit.
 *
 * Keep these equations in sync with ml/predict_twin_ml/synthetic.py.
 */

export type Mode = 'normal' | 'degrading' | 'failed';
export const MODES: readonly Mode[] = ['normal', 'degrading', 'failed'];

/** Real-world time for w to go 0 -> 1 at speedFactor = 1 (~6 months). */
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

export class DegradationModel {
  private w = 0;
  private _mode: Mode = 'normal';
  private _speedFactor = DEMO_SPEED_FACTOR;

  constructor(private readonly rng: () => number = Math.random) {}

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
      this.w = Math.min(1, this.w + (dtSeconds / SECONDS_TO_FAILURE_AT_1X) * this._speedFactor);
      if (this.w >= 1) this._mode = 'failed';
    }

    const w = this.w;
    const g = (sd: number) => gauss(0, sd, this.rng);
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
