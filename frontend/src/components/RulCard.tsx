import type { HealthResult } from '../types';
import { formatDuration } from '../util';
import { formatSpan } from './HealthHistoryCard';

/**
 * Remaining-useful-life KPI: the estimate in real time and its 80 % range. Blank while health is not falling.
 * `simulated` is null while the machine config is still loading. `historyDays`: length of the long-term history,
 * named when the estimate was fitted on it (rulSource 'history').
 */
export function RulCard({ health, simulated, historyDays }: { health: HealthResult | null; simulated: boolean | null; historyDays?: number | null }) {
  const ttf = health?.ttfRealS;
  const basis =
    health?.rulSource === 'history' ? (historyDays ? `from ${formatSpan(historyDays)} of history` : 'from the long-term history') : 'at real speed';
  return (
    <div className="kpi">
      <div className="kpi-label">Remaining useful life</div>
      <div className={`kpi-value kpi-ttf ${ttf == null ? 'is-empty' : ''}`}>{ttf == null ? '—' : `≈ ${formatDuration(ttf)}`}</div>
      <div className="kpi-help">
        {ttf != null
          ? health?.rulLowS != null && health?.rulHighS != null
            ? `80 % range ${formatDuration(health.rulLowS)} – ${formatDuration(health.rulHighS)} · ${basis}`
            : `Estimate · ${basis}`
          : simulated === false
            ? 'Shown while health is falling (needs a trend)'
            : 'Shown while health is falling'}
      </div>
    </div>
  );
}
