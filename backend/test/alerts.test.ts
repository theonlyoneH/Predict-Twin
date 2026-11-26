import { describe, expect, it } from 'vitest';
import { AlertEngine, closedState, MAX_GAP_MS, stepRule, type EngineEvent } from '../src/alerts/engine';
import { LIMITS, PUMP_THRESHOLD_RULES, RULES as BASE, RULES_BY_ID, thresholdRule } from '../src/alerts/rules';

const RULES = [...BASE, ...PUMP_THRESHOLD_RULES];
import type { HealthResult, LiveReading } from '../src/types';

const T0 = Date.parse('2026-12-01T10:00:00Z');
const sec = (s: number) => T0 + s * 1000;

function reading(s: number, temperature: number): LiveReading {
  const values = { temperature, vibration: 1.8, current: 12, rpm: 1480 };
  return { machineId: 1, ts: new Date(sec(s)).toISOString(), values, ...values, quality: 0, simMode: null, simWear: null };
}

function health(s: number, healthPct: number, earlyWarning = false, failureRisk = 0): HealthResult {
  return {
    machineId: 1,
    ts: new Date(sec(s)).toISOString(),
    anomalyScore: 0.5,
    ifHealth: earlyWarning ? 70 : 99,
    earlyWarning,
    mdScore: 2,
    healthPct,
    failureRisk,
    contributions: null,
    deviationSigma: null,
    ttfRealS: null,
    modelVersion: 'v2',
  };
}

/** Feed temperatures (1 Hz from t=0) through the engine; return events with their second. */
function runTemps(engine: AlertEngine, temps: number[], start = 0): (EngineEvent & { s: number })[] {
  const out: (EngineEvent & { s: number })[] = [];
  temps.forEach((t, i) => {
    for (const e of engine.evaluate(1, 'reading', reading(start + i, t), sec(start + i))) out.push({ ...e, s: start + i });
  });
  return out;
}

const tempRule = RULES_BY_ID.get('TH_TEMP')!;

describe('stepRule', () => {
  it('raises only after the condition is sustained for raiseForS', () => {
    let st = closedState();
    const evs: EngineEvent[] = [];
    for (let s = 0; s < 5; s++) {
      const r = stepRule(tempRule as never, st, reading(s, 80) as never, sec(s), 1);
      st = r.state;
      evs.push(...r.events);
      if (s < 4) expect(r.events).toHaveLength(0); // 4 s is not enough (raiseForS = 5)
    }
    expect(evs).toEqual([{ type: 'raise', ruleId: 'TH_TEMP', machineId: 1, ts: sec(4), value: 80 }]);
    expect(st.open).toBe(true);
  });

  it('an interruption restarts the run', () => {
    const engine = new AlertEngine([tempRule]);
    expect(runTemps(engine, [80, 80, 80, 80, 70, 80, 80, 80, 80])).toHaveLength(0);
    expect(runTemps(engine, [80], 9)).toHaveLength(1);
  });

  it('a gap longer than MAX_GAP_MS breaks the run', () => {
    let st = closedState();
    st = stepRule(tempRule as never, st, reading(0, 80) as never, sec(0), 1).state;
    st = stepRule(tempRule as never, st, reading(1, 80) as never, sec(1), 1).state;
    const late = 1 + MAX_GAP_MS / 1000 + 1;
    const r = stepRule(tempRule as never, st, reading(late, 80) as never, sec(late), 1);
    expect(r.events).toHaveLength(0);
    expect(r.state.runStart).toBe(sec(late));
  });

  it('ignores out-of-order samples', () => {
    let st = stepRule(tempRule as never, closedState(), reading(5, 80) as never, sec(5), 1).state;
    const r = stepRule(tempRule as never, st, reading(3, 80) as never, sec(3), 1);
    expect(r.state).toBe(st);
    st = r.state;
  });
});

describe('AlertEngine', () => {
  it('resolves only after the clear condition holds for clearForS', () => {
    const engine = new AlertEngine([tempRule]);
    runTemps(engine, Array(5).fill(80));
    const clear = LIMITS.sensors.temperature.clear - 1;
    const evs = runTemps(engine, Array(30).fill(clear), 5);
    expect(evs).toEqual([{ type: 'resolve', ruleId: 'TH_TEMP', machineId: 1, ts: sec(34), reason: 'auto', s: 34 }]);
    expect(engine.isOpen(1, 'TH_TEMP')).toBe(false);
  });

  it('hysteresis: noisy values around the limit do not flap', () => {
    const engine = new AlertEngine([tempRule]);
    // Raise once, then hover between the clear (73) and raise (75) limits with noise
    // that keeps dipping just below 73 for a few seconds at a time.
    runTemps(engine, Array(5).fill(76));
    const noisy = Array.from({ length: 300 }, (_, i) => (i % 20 < 15 ? 74 + (i % 3) * 0.4 : 72.5));
    const evs = runTemps(engine, noisy, 5);
    expect(evs).toHaveLength(0);
    expect(engine.isOpen(1, 'TH_TEMP')).toBe(true);
  });

  it('never opens a second alert for the same (machine, rule)', () => {
    const engine = new AlertEngine([tempRule]);
    const evs = runTemps(engine, Array(120).fill(90));
    expect(evs.filter((e) => e.type === 'raise')).toHaveLength(1);
  });

  it('machines are independent', () => {
    const engine = new AlertEngine([tempRule]);
    for (let s = 0; s < 5; s++) engine.evaluate(1, 'reading', reading(s, 80), sec(s));
    expect(engine.isOpen(1, 'TH_TEMP')).toBe(true);
    expect(engine.isOpen(2, 'TH_TEMP')).toBe(false);
  });

  it('reset closes every rule of the machine and they can raise again', () => {
    const engine = new AlertEngine(RULES);
    runTemps(engine, Array(5).fill(80));
    for (let s = 0; s < 10; s++) engine.evaluate(1, 'health', health(s, 50, true), sec(s));
    expect(engine.isOpen(1, 'TH_TEMP')).toBe(true);
    expect(engine.isOpen(1, 'AI_EARLY_WARNING')).toBe(true);
    expect(engine.isOpen(1, 'AI_HEALTH_LOW')).toBe(true);
    engine.resetMachine(1);
    expect(engine.isOpen(1, 'TH_TEMP')).toBe(false);
    expect(engine.isOpen(1, 'AI_HEALTH_LOW')).toBe(false);
    expect(runTemps(engine, Array(5).fill(80), 100).map((e) => e.type)).toEqual(['raise']);
  });

  it('escalation: critical opens alongside the still-open low-health alert', () => {
    const engine = new AlertEngine(RULES);
    const evs: EngineEvent[] = [];
    for (let s = 0; s < 10; s++) evs.push(...engine.evaluate(1, 'health', health(s, 70), sec(s)));
    for (let s = 10; s < 15; s++) evs.push(...engine.evaluate(1, 'health', health(s, 30), sec(s)));
    expect(evs.map((e) => e.ruleId)).toEqual(['AI_HEALTH_LOW', 'AI_HEALTH_CRITICAL']);
    expect(engine.isOpen(1, 'AI_HEALTH_LOW')).toBe(true);
  });

  it('a markOpen alert (loaded from the DB) is not raised again', () => {
    const engine = new AlertEngine([tempRule]);
    engine.markOpen(1, 'TH_TEMP');
    expect(runTemps(engine, Array(20).fill(80))).toHaveLength(0);
  });

  it('system rules: stale raises immediately, scorer-down after 30 s', () => {
    const engine = new AlertEngine(RULES);
    const sys = (s: number, stale: boolean, scorerDown: boolean) =>
      engine.evaluate(1, 'system', { ts: new Date(sec(s)).toISOString(), stale, scorerDown }, sec(s));
    expect(sys(0, true, false).map((e) => e.ruleId)).toEqual(['SYS_STALE']);
    expect(sys(1, false, false).map((e) => `${e.type}:${e.ruleId}`)).toEqual(['resolve:SYS_STALE']);
    const evs: EngineEvent[] = [];
    for (let s = 2; s < 40; s++) evs.push(...sys(s, false, true));
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ type: 'raise', ruleId: 'SYS_SCORER_DOWN', ts: sec(31) });
  });

  it('rule ids are unique and limits come from limits.json', () => {
    expect(new Set(RULES.map((r) => r.id)).size).toBe(RULES.length);
    expect(tempRule.threshold).toBe(LIMITS.sensors.temperature.value);
    expect(RULES_BY_ID.get('TH_RPM')!.raise(reading(0, 55) as never)).toBe(false);
  });
});

describe('per-sensor threshold rules', () => {
  const flag = thresholdRule({
    key: 'undervoltage', label: 'Under-voltage', unit: '', digits: 0, kind: 'flag', address: { nodeId: 'x' },
    modelFeature: false, limitOp: '>', limitValue: 0.5, limitClear: 0.5, twinPart: null, sort: 0,
  })!;
  const r = (s: number, v: number) => ({ machineId: 1, ts: new Date(sec(s)).toISOString(), values: { undervoltage: v }, quality: 0, simMode: null, simWear: null });

  it('a flag raises after 2 s set and clears after 10 s unset', () => {
    const engine = new AlertEngine([flag as never]);
    const ev: string[] = [];
    for (let s = 0; s < 3; s++) ev.push(...engine.evaluate(1, 'reading', r(s, 1), sec(s)).map((e) => e.type));
    for (let s = 3; s < 15; s++) ev.push(...engine.evaluate(1, 'reading', r(s, 0), sec(s)).map((e) => e.type));
    expect(ev).toEqual(['raise', 'resolve']);
    expect(flag.id).toBe('TH_UNDERVOLTAGE');
    expect(flag.severity).toBe('critical');
  });

  it('sensors without a limit get no rule; pump keys keep their Phase 2 ids', () => {
    expect(thresholdRule({ key: 'x', label: 'x', unit: '', digits: 0, kind: 'analog', address: { nodeId: 'x' }, modelFeature: true, limitOp: null, limitValue: null, limitClear: null, twinPart: null, sort: 0 })).toBeNull();
    expect(PUMP_THRESHOLD_RULES.map((x) => x.id)).toEqual(['TH_TEMP', 'TH_VIB', 'TH_CURRENT', 'TH_RPM']);
  });
});
