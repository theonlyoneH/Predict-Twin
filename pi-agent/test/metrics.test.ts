import { describe, expect, it } from 'vitest';
import { decodeThrottled, memUsedFromMeminfo, parseVolts, SimulatedPi } from '../src/metrics';

describe('Pi metric parsing', () => {
  it('decodes get_throttled bits (now flags only)', () => {
    expect(decodeThrottled('throttled=0x0')).toEqual({ underVoltage: false, freqCapped: false, throttled: false, softTempLimit: false });
    expect(decodeThrottled('throttled=0x50005')).toEqual({ underVoltage: true, freqCapped: false, throttled: true, softTempLimit: false });
    expect(decodeThrottled('throttled=0xe0008').softTempLimit).toBe(true);
    expect(decodeThrottled('garbage').underVoltage).toBe(false);
  });

  it('parses core volts and meminfo', () => {
    expect(parseVolts('volt=0.8500V')).toBeCloseTo(0.85);
    expect(parseVolts('')).toBeNull();
    expect(memUsedFromMeminfo('MemTotal:  1000 kB\nMemFree: 100 kB\nMemAvailable:  250 kB\n')).toBeCloseTo(75);
  });
});

describe('SimulatedPi', () => {
  /** Run s seconds; returns the last reading plus the lowest clock of the last 60 s. */
  const run = async (pi: SimulatedPi, s: number) => {
    let m = await pi.read();
    let minFreq = Infinity;
    let limitHit = false;
    for (let i = 1; i < s; i++) {
      m = await pi.read();
      if (i >= s - 60) {
        minFreq = Math.min(minFreq, m.cpuFreq);
        limitHit ||= m.softTempLimit || m.throttled;
      }
    }
    return { ...m, minFreq, limitHit };
  };

  it('a broken fan runs hotter at the same load and eventually throttles', async () => {
    const ok = new SimulatedPi(() => 0.5);
    ok.targetLoad = 100;
    const bad = new SimulatedPi(() => 0.5);
    bad.targetLoad = 100;
    bad.fanOk = false;
    const a = await run(ok, 1200);
    const b = await run(bad, 1200);
    expect(a.cpuTemp).toBeLessThan(75);
    expect(b.cpuTemp).toBeGreaterThan(a.cpuTemp + 10);
    expect(b.limitHit).toBe(true);
    expect(b.minFreq).toBeLessThan(a.minFreq - 300); // firmware caps the clock at the soft limit
  });

  it('under-voltage sets the flag and drops core volts', async () => {
    const pi = new SimulatedPi(() => 0.5);
    pi.underVoltage = true;
    const m = await pi.read();
    expect(m.underVoltage).toBe(true);
    expect(m.coreVolts).toBeLessThan(0.8);
  });
});
