import type { ReactNode } from 'react';
import { useStateCue } from '../motion';
import { BAND_LABEL, type FleetMachine } from '../types';
import { machineState } from './Shell';

/** One-line explanation of a machine's state. */
export function reason(m: FleetMachine): string {
  if (!m.available) return 'Device not reachable';
  if (m.modelStatus === 'untrained') return 'Learning normal behaviour: train the model in Settings';
  const h = m.latestHealth;
  if (!h || h.healthPct == null) return 'Waiting for the first health score';
  if (m.mode === 'failed') return 'Machine has failed: replace the part';
  const c = h.contributions;
  if (h.healthPct >= 95 && !h.earlyWarning) return 'Running normally';
  if (c) {
    const [key, share] = Object.entries(c).sort((a, b) => b[1] - a[1])[0];
    const label = key === 'temp_excess' ? 'Temperature above expected' : (m.sensors.find((s) => s.key === key)?.label ?? key);
    return `${label} is driving ${Math.round(share * 100)} % of the anomaly`;
  }
  return h.earlyWarning ? 'AI early warning: sensors drifting together' : 'Health below normal';
}

const GLYPH: Record<string, string> = {
  good: BAND_LABEL.good.icon,
  warning: BAND_LABEL.warning.icon,
  critical: BAND_LABEL.critical.icon,
  offline: '–',
  learning: '…',
  unknown: '?',
};

/** State chip: glyph and word together, so the state never depends on colour. */
export function StateChip({ m }: { m: FleetMachine }) {
  const st = machineState(m);
  return (
    <span className={`state-chip is-${st.cls}`}>
      <i aria-hidden>{GLYPH[st.cls]}</i>
      {st.label}
    </span>
  );
}

/** The first thing on a machine page: its state in one line, with the reason. Flashes once when it gets worse. */
export function StateLine({ m, scorerDown, children }: { m: FleetMachine | null; scorerDown: boolean; children?: ReactNode }) {
  const st = !m ? { cls: 'unknown', label: 'Connecting' } : scorerDown && m.available ? { cls: 'unknown', label: 'State unknown' } : machineState(m);
  const cue = useStateCue(m ? st.cls : null);
  const text = !m
    ? 'Waiting for the machine'
    : scorerDown && m.available
      ? 'The scoring service is not answering, so there is no current health score'
      : !m.available
        ? `${reason(m)}. Values on this page are the last ones received`
        : reason(m);
  return (
    <div className={`state-line is-${st.cls} ${cue}`}>
      <i className="state-glyph" aria-hidden>
        {GLYPH[st.cls]}
      </i>
      <div className="state-text">
        <div className="state-name">{st.label}</div>
        <div className="state-why">{text}</div>
      </div>
      {children}
    </div>
  );
}
