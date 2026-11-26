import { useState } from 'react';
import { Link } from 'react-router-dom';
import { RadialGauge } from '../../components/Gauges';
import { HealthChart } from '../../components/HealthChart';
import { MachineTwin } from '../../components/MachineTwin';
import { Segmented } from '../../components/ui';
import { RANGES, useEvents, useMachineAlerts, useMachineHealth, type Range } from '../../hooks/useData';
import type { useWebSocket } from '../../hooks/useWebSocket';
import { formatDuration } from '../MachinePage';
import { EventList } from './EventsTab';

export function OverviewTab({ machineId, live }: { machineId: number; live: ReturnType<typeof useWebSocket> }) {
  const [range, setRange] = useState<Range>('live');
  const { points, latest: health } = useMachineHealth(machineId, range);
  const rangeMs = RANGES[range].ms;
  const markers = useMachineAlerts(machineId, rangeMs);
  const events = useEvents(machineId, 8);
  const { readings, status } = live;
  const latest = readings.at(-1);
  const scorerDown = status?.scorer === 'down';
  const now = latest ? Date.parse(latest.ts) : Date.now();
  const ttf = health?.ttfRealS;

  return (
    <div className="stack-lg">
      <section className="kpis" aria-label="Key figures">
        <div className="card kpi-card kpi-gauge">
          <RadialGauge value={scorerDown ? null : health?.healthPct} size={120} />
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">Failure risk</div>
          <div className="kpi-value">
            {health?.failureRisk == null || scorerDown ? '—' : Math.round(health.failureRisk)}
            <span className="kpi-unit">%</span>
          </div>
          <div className="kpi-help">Health loss and how fast it is falling</div>
        </div>
        <div className={`card kpi-card ${health?.earlyWarning ? 'kpi-alert' : ''}`}>
          <div className="kpi-label">AI early warning</div>
          <div className="kpi-flag">{health?.earlyWarning == null ? '—' : health.earlyWarning ? '▲ Active' : '✓ None'}</div>
          <div className="kpi-help">
            Anomaly model at {health?.ifHealth == null ? '—' : `${Math.round(health.ifHealth)} %`} · warns below 80 %
          </div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">Time to failure</div>
          <div className="kpi-value kpi-ttf">{ttf == null ? '—' : `≈ ${formatDuration(ttf)}`}</div>
          <div className="kpi-help">{ttf == null ? 'Shown while health is falling' : 'At real speed · estimate'}</div>
        </div>
      </section>

      <section className="overview-grid">
        <MachineTwin health={health} reading={latest} scorerDown={scorerDown} />
        <HealthChart
            controls={
              <Segmented
                label="Time range"
                value={range}
                onChange={setRange}
                options={(Object.keys(RANGES) as Range[]).map((r) => ({ value: r, label: r === 'live' ? 'Live' : RANGES[r].label }))}
              />
            }
            points={points}
            alerts={markers}
            fromMs={now - rangeMs}
            toMs={now}
            showSeconds={range === 'live' || range === '30m'}
            filename={`${status?.name ?? machineId}-health-${range}.csv`}
          />
      </section>

      <section className="card">
        <div className="section-bar">
          <h2 className="section-title">What happened</h2>
          <Link to={`/machines/${machineId}/events`} className="link-more">
            All events →
          </Link>
        </div>
        <EventList events={events} compact />
      </section>
    </div>
  );
}
