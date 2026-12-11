import { describe, expect, it } from 'vitest';
import { buildParts, PROFILE_TWIN, twinKind } from './parts';
import type { HealthResult } from '../../types';

const sensors = [
  { key: 'level_pct', label: 'Tank level', unit: '%', limitOp: '>' as const, limitValue: 95 },
  { key: 'distance_mm', label: 'Distance to surface', unit: 'mm' },
  { key: 'echo_pct', label: 'Echo strength', unit: '%', limitOp: '<' as const, limitValue: 40 },
  { key: 'noise_mm', label: 'Distance noise', unit: 'mm', limitOp: '>' as const, limitValue: 6 },
  { key: 'ringdown_ms', label: 'Ring-down time', unit: 'ms', limitOp: '>' as const, limitValue: 2.6 },
  { key: 'transducer_temp', label: 'Transducer temperature', unit: '°C' },
  { key: 'supply_v', label: 'Supply voltage', unit: 'V', limitOp: '<' as const, limitValue: 21.6 },
];
const healthy = { level_pct: 50, distance_mm: 1125, echo_pct: 86, noise_mm: 0.7, ringdown_ms: 1.1, transducer_temp: 24, supply_v: 24 };
const health = (sigma: Record<string, number>) => ({ healthPct: 90, deviationSigma: sigma, contributions: null }) as unknown as HealthResult;

describe('ultrasonic level twin', () => {
  it('is a built-in 3D twin for the ultrasonic-level profile', () => {
    expect(PROFILE_TWIN['ultrasonic-level']).toBe('level');
    expect(twinKind('level', null)).toBe('level');
  });

  it('has face, transducer, tank and electronics parts, all normal when healthy', () => {
    const parts = buildParts({ twin: 'level', sensors, values: healthy, health: health({ echo_pct: 0.5, noise_mm: 0.4, ringdown_ms: 0.3 }), scored: true });
    expect(parts.map((p) => p.id)).toEqual(['face', 'transducer', 'tank', 'electronics']);
    expect(parts.every((p) => p.level === 'good')).toBe(true);
  });

  it('colours the face from the model (σ) and the tank from the high-level limit', () => {
    const parts = buildParts({
      twin: 'level',
      sensors,
      values: { ...healthy, level_pct: 97 },
      health: health({ echo_pct: 3, noise_mm: 1, ringdown_ms: 0.2 }),
      scored: true,
    });
    const by = Object.fromEntries(parts.map((p) => [p.id, p.level]));
    expect(by.face).toBe('warning');
    expect(by.transducer).toBe('good');
    expect(by.tank).toBe('critical');
  });

  it('shows an ageing transducer once ring-down passes its limit', () => {
    const parts = buildParts({ twin: 'level', sensors, values: { ...healthy, ringdown_ms: 2.9 }, health: null, scored: false });
    expect(parts.find((p) => p.id === 'transducer')?.level).toBe('critical');
  });
});
