/**
 * Pure alert state machine. No I/O: the service feeds samples in and turns the
 * returned events into DB rows and WebSocket messages.
 *
 * Per (machine, rule):
 *   closed: count how long `raise` has held continuously; raise once it has held
 *           for raiseForS (consecutive samples, gaps > MAX_GAP_MS restart the run).
 *   open:   count how long `clear` has held continuously; resolve after clearForS.
 *           Values between the raise and clear limits keep it open (hysteresis).
 */
import type { Rule } from './rules';

/** A gap longer than this between samples breaks a "sustained" run. */
export const MAX_GAP_MS = 5_000;

export interface RuleState {
  open: boolean;
  /** ts (ms) of the first sample of the current raise/clear run. */
  runStart: number | null;
  /** ts (ms) of the previous sample in the run. */
  lastTs: number | null;
}

export type EngineEvent =
  | { type: 'raise'; ruleId: string; machineId: number; ts: number; value: number | null }
  | { type: 'resolve'; ruleId: string; machineId: number; ts: number; reason: 'auto' };

export const closedState = (): RuleState => ({ open: false, runStart: null, lastTs: null });

/** Duration covered by a run of 1 Hz samples from start to now, counting both ends' seconds. */
const held = (start: number, now: number) => (now - start) / 1000 + 1;

export function stepRule<S>(
  rule: Pick<Rule, 'id' | 'raiseForS' | 'clearForS'> & { raise: (s: S) => boolean; clear: (s: S) => boolean; value: (s: S) => number | null },
  state: RuleState,
  sample: S,
  tsMs: number,
  machineId: number,
): { state: RuleState; events: EngineEvent[] } {
  if (state.lastTs != null && tsMs <= state.lastTs) return { state, events: [] }; // out of order / duplicate
  const cond = state.open ? rule.clear(sample) : rule.raise(sample);
  if (!cond) return { state: { open: state.open, runStart: null, lastTs: tsMs }, events: [] };

  const contiguous = state.runStart != null && state.lastTs != null && tsMs - state.lastTs <= MAX_GAP_MS;
  const runStart = contiguous ? state.runStart! : tsMs;
  const need = state.open ? rule.clearForS : rule.raiseForS;
  if (held(runStart, tsMs) >= need) {
    const events: EngineEvent[] = state.open
      ? [{ type: 'resolve', ruleId: rule.id, machineId, ts: tsMs, reason: 'auto' }]
      : [{ type: 'raise', ruleId: rule.id, machineId, ts: tsMs, value: rule.value(sample) }];
    return { state: { open: !state.open, runStart: null, lastTs: tsMs }, events };
  }
  return { state: { open: state.open, runStart, lastTs: tsMs }, events: [] };
}

/** Holds the RuleState of every (machine, rule); still free of I/O. */
export class AlertEngine {
  private states = new Map<string, RuleState>();

  constructor(private readonly rules: Rule[]) {}

  private key(machineId: number, ruleId: string) {
    return `${machineId}:${ruleId}`;
  }

  get(machineId: number, ruleId: string): RuleState {
    return this.states.get(this.key(machineId, ruleId)) ?? closedState();
  }

  isOpen(machineId: number, ruleId: string): boolean {
    return this.get(machineId, ruleId).open;
  }

  /** Feed one sample to every rule that takes this input. */
  evaluate(machineId: number, input: Rule['input'], sample: unknown, tsMs: number, rules: Rule[] = this.rules): EngineEvent[] {
    const events: EngineEvent[] = [];
    for (const rule of rules) {
      if (rule.input !== input) continue;
      const k = this.key(machineId, rule.id);
      const r = stepRule(rule as Rule<never> as never, this.states.get(k) ?? closedState(), sample as never, tsMs, machineId);
      this.states.set(k, r.state);
      events.push(...r.events);
    }
    return events;
  }

  /** Mark an alert as open (start-up load from the DB). */
  markOpen(machineId: number, ruleId: string): void {
    this.states.set(this.key(machineId, ruleId), { open: true, runStart: null, lastTs: null });
  }

  /** Closed outside the engine (manual resolve). */
  markClosed(machineId: number, ruleId: string): void {
    this.states.set(this.key(machineId, ruleId), closedState());
  }

  /** Machine reset: every rule of that machine starts from scratch. */
  resetMachine(machineId: number): void {
    for (const k of [...this.states.keys()]) if (k.startsWith(`${machineId}:`)) this.states.delete(k);
  }
}
