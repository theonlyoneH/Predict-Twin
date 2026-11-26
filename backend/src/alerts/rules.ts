/**
 * Declarative alert rules. Each rule says what it looks at (`input`), when to
 * raise (condition sustained for raiseForS) and when to clear (a separate,
 * hysteresis condition sustained for clearForS).
 *
 * Plant limits come from limits.json, which GET /api/config/limits also serves
 * to the frontend, so UI and engine always use the same numbers.
 */
import limitsJson from './limits.json';
import type { MachineConfig, SensorConfig } from '../devices/types';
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

/** Phase 2 rule ids for the pump sensors (kept so existing alerts and the smoke test still match). */
const LEGACY_IDS: Record<string, string> = { temperature: 'TH_TEMP', vibration: 'TH_VIB', current: 'TH_CURRENT', rpm: 'TH_RPM' };

export function thresholdRuleId(key: string): string {
  return LEGACY_IDS[key] ?? 'TH_' + key.toUpperCase();
}

/** Plant-limit rule for one configured sensor. Flags (0/1) raise after 2 s and clear after 10 s. */
export function thresholdRule(s: SensorConfig): Rule<'reading'> | null {
  if (!s.limitOp || s.limitValue == null) return null;
  const op = s.limitOp;
  const lim = s.limitValue;
  const clr = s.limitClear ?? lim;
  const get = (r: LiveReading) => {
    const v = (r.values ?? (r as Record<string, unknown>))[s.key];
    return typeof v === 'number' ? v : null;
  };
  const flag = s.kind === 'flag';
  return {
    id: thresholdRuleId(s.key),
    source: 'threshold',
    severity: flag && /volt/i.test(s.key) ? 'critical' : 'warning',
    input: 'reading',
    raise: (r) => {
      const v = get(r);
      return v != null && (op === '>' ? v > lim : v < lim);
    },
    clear: (r) => {
      const v = get(r);
      if (v == null) return false;
      if (op === '>') return flag ? v <= clr : v < clr;
      return flag ? v >= clr : v > clr;
    },
    raiseForS: flag ? 2 : 5,
    clearForS: flag ? 10 : 30,
    value: get,
    threshold: lim,
    message: (v) =>
      flag
        ? s.label + ': reported by the device'
        : (s.label + ' ' + fmt(v, s.digits) + ' ' + s.unit + ' ' + op + ' limit ' + lim + ' ' + s.unit).replace(/\s+/g, ' '),
  };
}

export function thresholdRulesFor(m: MachineConfig | undefined): Rule[] {
  return (m?.sensors ?? []).map(thresholdRule).filter((x): x is Rule<'reading'> => x !== null) as Rule[];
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

/** AI + system rules (same for every machine); plant-limit rules come from each machine's sensors. */
export const BASE_RULES = RULES;

/** Pump threshold rules from limits.json (tests and machines without their own config). */
export const PUMP_THRESHOLD_RULES: Rule[] = (['temperature', 'vibration', 'current', 'rpm'] as SensorKey[]).map((k, i) => {
  const l = LIMITS.sensors[k];
  return thresholdRule({
    key: k,
    label: ['Temperature', 'Vibration', 'Current', 'Speed'][i],
    unit: l.unit,
    digits: [1, 2, 2, 0][i],
    kind: 'analog',
    address: { nodeId: '' },
    modelFeature: true,
    limitOp: l.op,
    limitValue: l.value,
    limitClear: l.clear,
    twinPart: null,
    sort: i,
  })! as Rule;
});

export const RULES_BY_ID = new Map([...RULES, ...PUMP_THRESHOLD_RULES].map((r) => [r.id, r]));
