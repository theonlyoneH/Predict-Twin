import { describe, expect, it } from 'vitest';
import { DEMO_SPEED_FACTOR, MachineConfig, MachineSim, mulberry32, parseMachines } from '../src/degradation';

const quiet = (cfg: Partial<MachineConfig> = {}) => new MachineSim({ name: 'T', ...cfg }, { noiseScale: 0 });

/** Ticks (1 s each) until the machine reports failed. */
function ticksToFailure(sim: MachineSim, max = 10_000): number {
  sim.setMode('degrading');
  for (let i = 1; i <= max; i++) if (sim.step(1).mode === 'failed') return i;
  return Infinity;
}

describe('MachineSim formulas (noise = 0)', () => {
  it('matches the PROGRESS.md table at w = 0', () => {
    const t = quiet().step(0);
    expect(t.temperature).toBeCloseTo(55);
    expect(t.vibration).toBeCloseTo(1.8);
    expect(t.current).toBeCloseTo(12);
    expect(t.rpm).toBeCloseTo(1480);
    expect(t.wear).toBe(0);
  });

  it('matches the PROGRESS.md table at w = 1', () => {
    const sim = quiet();
    sim.setMode('failed');
    const t = sim.step(1);
    expect(t.temperature).toBeCloseTo(80);
    expect(t.vibration).toBeCloseTo(7.8);
    expect(t.current).toBeCloseTo(15.5);
    expect(t.rpm).toBeCloseTo(1440);
  });
});

describe('MachineSim modes', () => {
  it('normal mode freezes wear', () => {
    const sim = quiet({ initialWear: 0.3 });
    for (let i = 0; i < 100; i++) sim.step(1);
    expect(sim.wear).toBe(0.3);
  });

  it('degrading reaches w = 1 and switches to failed (~300 ticks at demo speed)', () => {
    const sim = quiet();
    const n = ticksToFailure(sim);
    expect(n).toBeGreaterThanOrEqual(299);
    expect(n).toBeLessThanOrEqual(301);
    expect(sim.wear).toBe(1);
    expect(sim.mode).toBe('failed');
  });

  it('reset sets w = 0 and mode = normal', () => {
    const sim = quiet({ initialMode: 'failed' });
    expect(sim.wear).toBe(1);
    sim.reset();
    expect(sim.wear).toBe(0);
    expect(sim.mode).toBe('normal');
  });

  it('wearRateMultiplier scales time to failure', () => {
    const base = ticksToFailure(quiet());
    const fast = ticksToFailure(quiet({ wearRateMultiplier: 1.4 }));
    const slow = ticksToFailure(quiet({ wearRateMultiplier: 0.7 }));
    expect(fast / base).toBeCloseTo(1 / 1.4, 1);
    expect(slow / base).toBeCloseTo(1 / 0.7, 1);
  });

  it('speedFactor rejects non-positive values', () => {
    const sim = quiet();
    expect(() => {
      sim.speedFactor = 0;
    }).toThrow();
    expect(sim.speedFactor).toBe(DEMO_SPEED_FACTOR);
  });
});

describe('seeding and config', () => {
  it('same seed gives the same readings', () => {
    const a = new MachineSim({ name: 'A', seed: 7 });
    const b = new MachineSim({ name: 'B', seed: 7 });
    expect(a.step(1)).toEqual(b.step(1));
    expect(mulberry32(1)()).not.toBe(mulberry32(2)());
  });

  it('parseMachines validates names and duplicates', () => {
    expect(parseMachines([{ name: 'M1' }, { name: 'M2' }])).toHaveLength(2);
    expect(() => parseMachines([])).toThrow();
    expect(() => parseMachines([{ name: 'M1' }, { name: 'M1' }])).toThrow(/duplicate/);
    expect(() => parseMachines([{ name: 'bad name' }])).toThrow();
  });
});
