/**
 * Declarative alert rules. Each rule says what it looks at (`input`), when to
 * raise (condition sustained for raiseForS) and when to clear (a separate,
 * hysteresis condition sustained for clearForS).
 *
 * Plant limits come from limits.json, which GET /api/config/limits also serves
 * to the frontend, so UI and engine always use the same numbers.
 */
import limitsJson from './limits.json';
import type { AlertSeverity, AlertSource, HealthResult, LiveReading } from '../types';

export type SensorKey = 'temperature' | 'vibration' | 'current' | 'rpm';

export interface SensorLimit {
  op: '>' | '<';
  value: number;
  clear: number;
  unit: string;
  note: string;
}

export interface Limits {
  sensors: Record<SensorKey, SensorLimit>;
  ai: {
    healthLow: number;
    healthLowClear: number;
    healthCritical: number;
    healthCriticalClear: number;
    riskHigh: number;
    riskHighClear: number;
  };
}

export const LIMITS = limitsJson as Limits;

/** System sample, produced once per second per machine by the service. */
export interface SystemSample {
  ts: string;
  /** OPC connected but no reading for this machine for 10 s. */
  stale: boolean;
  /** Scorer state is 'down' (duration handled by raiseForS). */
  scorerDown: boolean;
}

export type RuleInput = 'health' | 'reading' | 'system';
type SampleOf<I extends RuleInput> = I extends 'health' ? HealthResult : I extends 'reading' ? LiveReading : SystemSample;

export interface Rule<I extends RuleInput = RuleInput> {
  id: string;
  source: AlertSource;
  severity: AlertSeverity;
  input: I;
  raise: (s: SampleOf<I>) => boolean;
  clear: (s: SampleOf<I>) => boolean;
  raiseForS: number;
  clearForS: number;
  value: (s: SampleOf<I>) => number | null;
  threshold: number | null;
  message: (value: number | null) => string;
}

const fmt = (v: number | null, d = 1) => (v == null ? '—' : v.toFixed(d));

function threshold(key: SensorKey, id: string, label: string, digits: number): Rule<'reading'> {
  const l = LIMITS.sensors[key];
  const over = (v: number | null, lim: number) => v != null && (l.op === '>' ? v > lim : v < lim);
  const back = (v: number | null, lim: number) => v != null && (l.op === '>' ? v < lim : v > lim);
  return {
    id,
    source: 'threshold',
    severity: 'warning',
    input: 'reading',
    raise: (r) => over(r[key], l.value),
    clear: (r) => back(r[key], l.clear),
    raiseForS: 5,
    clearForS: 30,
    value: (r) => r[key],
    threshold: l.value,
    message: (v) => `${label} ${fmt(v, digits)} ${l.unit} ${l.op} plant limit ${l.value} ${l.unit}`,
  };
}

const ai = LIMITS.ai;

export const RULES: Rule[] = [
  {
    id: 'AI_EARLY_WARNING',
    source: 'ai',
    severity: 'warning',
    input: 'health',
    raise: (h) => h.earlyWarning === true,
    clear: (h) => h.earlyWarning === false,
    raiseForS: 10,
    clearForS: 30,
    value: (h) => h.ifHealth,
    threshold: 80,
    message: (v) => `AI early warning: anomaly model health ${fmt(v)} % (< 80 %), sensors drifting together`,
  } as Rule<'health'>,
  {
    id: 'AI_HEALTH_LOW',
    source: 'ai',
    severity: 'warning',
    input: 'health',
    raise: (h) => h.healthPct != null && h.healthPct < ai.healthLow,
    clear: (h) => h.healthPct != null && h.healthPct > ai.healthLowClear,
    raiseForS: 10,
    clearForS: 30,
    value: (h) => h.healthPct,
    threshold: ai.healthLow,
    message: (v) => `Health ${fmt(v)} % below ${ai.healthLow} %`,
  } as Rule<'health'>,
  {
    id: 'AI_HEALTH_CRITICAL',
    source: 'ai',
    severity: 'critical',
    input: 'health',
    raise: (h) => h.healthPct != null && h.healthPct < ai.healthCritical,
    clear: (h) => h.healthPct != null && h.healthPct > ai.healthCriticalClear,
    raiseForS: 5,
    clearForS: 30,
    value: (h) => h.healthPct,
    threshold: ai.healthCritical,
    message: (v) => `Health critical: ${fmt(v)} % below ${ai.healthCritical} %`,
  } as Rule<'health'>,
  {
    id: 'AI_RISK_HIGH',
    source: 'ai',
    severity: 'critical',
    input: 'health',
    raise: (h) => h.failureRisk != null && h.failureRisk > ai.riskHigh,
    clear: (h) => h.failureRisk != null && h.failureRisk < ai.riskHighClear,
    raiseForS: 5,
    clearForS: 30,
    value: (h) => h.failureRisk,
    threshold: ai.riskHigh,
    message: (v) => `Failure risk ${fmt(v)} % above ${ai.riskHigh} %`,
  } as Rule<'health'>,
  threshold('temperature', 'TH_TEMP', 'Temperature', 1),
  threshold('vibration', 'TH_VIB', 'Vibration', 2),
  threshold('current', 'TH_CURRENT', 'Current', 2),
  threshold('rpm', 'TH_RPM', 'Speed', 0),
  {
    id: 'SYS_STALE',
    source: 'system',
    severity: 'warning',
    input: 'system',
    raise: (s) => s.stale, // the 10 s is part of the condition
    clear: (s) => !s.stale,
    raiseForS: 0,
    clearForS: 0,
    value: () => null,
    threshold: null,
    message: () => 'No readings for 10 s while the OPC UA server is connected',
  } as Rule<'system'>,
  {
    id: 'SYS_SCORER_DOWN',
    source: 'system',
    severity: 'warning',
    input: 'system',
    raise: (s) => s.scorerDown,
    clear: (s) => !s.scorerDown,
    raiseForS: 30,
    clearForS: 0,
    value: () => null,
    threshold: null,
    message: () => 'Scoring service unreachable for 30 s: health and AI alerts are paused',
  } as Rule<'system'>,
];

export const RULES_BY_ID = new Map(RULES.map((r) => [r.id, r]));
