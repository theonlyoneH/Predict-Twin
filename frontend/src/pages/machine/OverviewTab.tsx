import { useState } from 'react';
import { Link } from 'react-router-dom';
import { RadialGauge } from '../../components/Gauges';
import { HealthChart } from '../../components/HealthChart';
import { MachineTwin } from '../../components/MachineTwin';
import { Segmented } from '../../components/ui';
import { RANGES, useEvents, useMachineAlerts, useMachineHealth, useModelInfo, type Range } from '../../hooks/useData';
import type { useWebSocket } from '../../hooks/useWebSocket';
import type { MachineConfig } from '../../types';
import { formatDuration } from '../MachinePage';
import { EventList } from './EventsTab';

export function OverviewTab({ machineId, live, config }: { machineId: number; live: ReturnType<typeof useWebSocket>; config: MachineConfig | null }) {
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
  const untrained = status?.modelStatus === 'untrained';

  return (
    <div className="stack-lg">
      {untrained && <LearningBanner machineId={machineId} />}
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
          <div className="kpi-label">Remaining useful life</div>
          <div className="kpi-value kpi-ttf">{ttf == null ? '—' : `≈ ${formatDuration(ttf)}`}</div>
          <div className="kpi-help">
            {ttf != null
              ? health?.rulLowS != null && health?.rulHighS != null
                ? `80 % range ${formatDuration(health.rulLowS)} – ${formatDuration(health.rulHighS)} · at real speed`
                : 'At real speed · estimate'
              : config && !config.simulated ? 'Shown while health is falling (needs a trend)' : 'Shown while health is falling'}
          </div>
        </div>
      </section>

      <MachineTwin health={health} reading={latest} scorerDown={scorerDown} config={config} status={status} untrained={untrained} />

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
        untrained={untrained}
        filename={`${status?.name ?? machineId}-health-${range}.csv`}
      />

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

/** Shown while a new machine has no model: how much normal data is collected, and where to train. */
function LearningBanner({ machineId }: { machineId: number }) {
  const { info } = useModelInfo(machineId);
  const mins = info ? Math.floor(info.baseline.rows / 60) : 0;
  const need = info?.baseline.minutes ?? 30;
  const pct = info ? Math.min(100, (100 * info.baseline.rows) / Math.max(1, info.baseline.neededRows)) : 0;
  const ready = info ? info.baseline.rows >= info.baseline.neededRows : false;
  return (
    <section className="card learning" aria-live="polite">
      <div className="learning-text">
        <div className="section-title">{ready ? 'Ready to train' : 'Learning normal behaviour'}</div>
        <div className="small muted">
          {mins} of {need} min of normal data collected. Health, risk and AI alerts start once the model is trained; plant-limit and
          device-flag alerts already work.
        </div>
        <div className="wear-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
          <div className="wear-fill progress-fill" style={{ width: `${pct}%` }} />
        </div>
      </div>
      <Link to={`/machines/${machineId}/settings`} className={`btn ${ready ? 'btn-primary' : 'btn-secondary'} btn-md`}>
        {ready ? 'Train model' : 'Model settings'}
      </Link>
    </section>
  );
}
