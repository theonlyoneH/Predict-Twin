import { describe, expect, it } from 'vitest';
import { Merger, PUMP_SENSORS as SENSORS } from '../src/merge';

const pump = () => SENSORS;

const T0 = new Date('2026-12-01T10:00:00.200Z');
const at = (sec: number) => new Date(T0.getTime() + sec * 1000);
const values = { temperature: 55, vibration: 1.8, current: 12, rpm: 1480 } as const;

function pushAll(m: Merger, machineId: number, sec: number, now = 0, skip: string[] = []) {
  const rows = [];
  for (const s of SENSORS) {
    if (skip.includes(s)) continue;
    const r = m.push(machineId, s, values[s] + machineId, 0, at(sec), now);
    if (r) rows.push(r);
  }
  return rows;
}

describe('Merger', () => {
  it('groups the four sensors of one second into one row per machine', () => {
    const m = new Merger(pump);
    expect(pushAll(m, 1, 0)).toHaveLength(1);
    const [row] = pushAll(m, 2, 0);
    expect(row.machineId).toBe(2);
    expect(row.sec).toBe(Math.floor(at(0).getTime() / 1000));
    expect(row.values).toEqual({ temperature: 57, vibration: 3.8, current: 14, rpm: 1482 });
    expect(row.quality).toBe(0);
    expect(m.pending()).toBe(0);
  });

  it('keeps separate rows for different seconds', () => {
    const m = new Merger(pump);
    m.push(1, 'temperature', 1, 0, at(0));
    m.push(1, 'temperature', 2, 0, at(1));
    expect(m.pending()).toBe(2);
  });

  it('a late value for machine A does not complete a row for machine B', () => {
    const m = new Merger(pump);
    pushAll(m, 2, 0, 0, ['rpm']); // machine 2 is missing rpm
    expect(m.push(1, 'rpm', 1480, 0, at(0), 0)).toBeNull();
    expect(m.pending()).toBe(2);
    const done = m.push(2, 'rpm', 1480, 0, at(0), 0);
    expect(done?.machineId).toBe(2);
  });

  it('forward-fills after the timeout and marks the row uncertain (quality 1)', () => {
    const m = new Merger(pump, 2500);
    pushAll(m, 1, 0, 0); // establishes last-known values
    pushAll(m, 1, 1, 1000, ['vibration']);
    expect(m.flushStale(3000)).toHaveLength(0); // 2.0 s old: not stale yet
    const [row] = m.flushStale(3600);
    expect(row.values.vibration).toBe(2.8); // last known for machine 1
    expect(row.quality).toBe(1);
    expect(m.pending()).toBe(0);
  });

  it('forward-fill uses only the same machine; unknown values stay null', () => {
    const m = new Merger(pump, 2500);
    pushAll(m, 1, 0, 0);
    pushAll(m, 2, 1, 0, ['current']);
    const [row] = m.flushStale(3000);
    expect(row.machineId).toBe(2);
    expect(row.values.current).toBeNull();
    expect(row.quality).toBe(1);
  });

  it('quality is the worst severity seen and non-numeric values become null', () => {
    const m = new Merger(pump);
    m.push(1, 'temperature', 55, 0, at(0));
    m.push(1, 'vibration', 'x', 2, at(0));
    m.push(1, 'current', NaN, 0, at(0));
    const row = m.push(1, 'rpm', 1480, 1, at(0))!;
    expect(row.quality).toBe(2);
    expect(row.values.vibration).toBeNull();
    expect(row.values.current).toBeNull();
  });

  it('stale rows are flushed oldest first', () => {
    const m = new Merger(pump, 100);
    m.push(1, 'temperature', 1, 0, at(5), 0);
    m.push(1, 'temperature', 1, 0, at(3), 0);
    expect(m.flushStale(1000).map((r) => r.sec - Math.floor(T0.getTime() / 1000))).toEqual([3, 5]);
  });
});

describe('Merger with per-machine sensor sets', () => {
  it('completes rows from each machine own keys', () => {
    const keys: Record<number, string[]> = { 1: ['a', 'b'], 2: ['x'] };
    const m = new Merger((id) => keys[id] ?? []);
    expect(m.push(1, 'a', 1, 0, at(0))).toBeNull();
    expect(m.push(2, 'x', 9, 0, at(0))?.values).toEqual({ x: 9 });
    expect(m.push(1, 'b', 2, 0, at(0))?.values).toEqual({ a: 1, b: 2 });
  });

  it('ignores keys that are not configured for the machine', () => {
    const m = new Merger(() => ['a']);
    expect(m.push(1, 'zzz', 1, 0, at(0))).toBeNull();
    expect(m.pending()).toBe(0);
  });
});
