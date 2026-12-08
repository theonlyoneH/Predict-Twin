import type { HealthResult } from '../types';
import { formatDuration } from '../util';

/**
 * Remaining-useful-life KPI: the estimate in real time and its 80 % range. Blank while health is not falling.
 * `simulated` is null while the machine config is still loading.
 */
export function RulCard({ health, simulated }: { health: HealthResult | null; simulated: boolean | null }) {
  const ttf = health?.ttfRealS;
  return (
    <div className="card kpi-card">
      <div className="kpi-label">Remaining useful life</div>
      <div className="kpi-value kpi-ttf">{ttf == null ? '—' : `≈ ${formatDuration(ttf)}`}</div>
      <div className="kpi-help">
        {ttf != null
          ? health?.rulLowS != null && health?.rulHighS != null
            ? `80 % range ${formatDuration(health.rulLowS)} – ${formatDuration(health.rulHighS)} · at real speed`
            : 'At real speed · estimate'
          : simulated === false
            ? 'Shown while health is falling (needs a trend)'
            : 'Shown while health is falling'}
      </div>
    </div>
  );
}
