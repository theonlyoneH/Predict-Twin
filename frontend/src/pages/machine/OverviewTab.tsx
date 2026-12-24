import { memo, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { RadialGauge } from '../../components/Gauges';
import { HealthChart } from '../../components/HealthChart';
import { StateLine } from '../../components/MachineState';
import { Drivers, MachineTwin } from '../../components/MachineTwin';
import { Segmented } from '../../components/ui';
import { historySpanDays, RANGES, useEvents, useFleetSummary, useHealthHistory, useMachineAlerts, useMachineHealth, useModelInfo, type Range } from '../../hooks/useData';
import type { useWebSocket } from '../../hooks/useWebSocket';
import type { MachineConfig } from '../../types';
import { HealthHistoryCard } from '../../components/HealthHistoryCard';
import { RulCard } from '../../components/RulCard';
import { EventList } from './EventsTab';

// These two change every few minutes; the live values above them every second.
const HistoryCard = memo(HealthHistoryCard);
const Events = memo(EventList);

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
  const known = useFleetSummary()?.find((m) => m.id === machineId);
  const untrained = (status?.modelStatus ?? known?.modelStatus) === 'untrained';
  const offline = status ? !status.connected || !status.available : known?.available === false;
  const machine = useMemo(
    () =>
      known
        ? { ...known, available: !offline && known.available, mode: status?.mode ?? known.mode, modelStatus: untrained ? 'untrained' : known.modelStatus, latestHealth: health ?? known.latestHealth }
        : null,
    [known, offline, status?.mode, untrained, health],
  );
  // no model, or no answer from it: an old score must not look like a current one
  const score = scorerDown || untrained ? null : health;
  const history = useHealthHistory(machineId);

  return (
    <div className="stack-lg">
      {untrained && <LearningBanner machineId={machineId} />}
      <MachineTwin
        health={health}
        reading={latest}
        scorerDown={scorerDown}
        config={config}
        status={status}
        untrained={untrained}
        head={<StateLine m={machine} scorerDown={scorerDown} />}
      />

      <section className={`card kpis ${offline ? 'is-stale' : ''}`} aria-label="Key figures">
        <div className="kpi">
          <RadialGauge value={score?.healthPct} note={scorerDown ? 'No current score' : untrained ? 'Learning' : 'Waiting for a score'} />
        </div>
        <div className="kpi">
          <div className="kpi-label">Failure risk</div>
          <div className={`kpi-value ${score?.failureRisk == null ? 'is-empty' : ''}`}>
            {score?.failureRisk == null ? '—' : Math.round(score.failureRisk)}
            {score?.failureRisk != null && <span className="kpi-unit">%</span>}
          </div>
          <div className="kpi-help">Health loss and how fast it is falling</div>
        </div>
        <div className={`kpi ${score?.earlyWarning ? 'kpi-alert' : ''}`}>
          <div className="kpi-label">AI early warning</div>
          <div className={`kpi-flag ${score?.earlyWarning == null ? 'is-empty' : ''}`}>{score?.earlyWarning == null ? '—' : score.earlyWarning ? '▲ Active' : '✓ None'}</div>
          <div className="kpi-help">
            Anomaly model at {score?.ifHealth == null ? '—' : `${Math.round(score.ifHealth)} %`} · warns below 80 %
          </div>
        </div>
        <RulCard health={score} simulated={config ? config.simulated : null} historyDays={historySpanDays(history.points)} />
      </section>

      <div className="overview-grid">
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
      <Drivers health={scorerDown ? null : health} config={config} untrained={untrained} />

      <HistoryCard points={history.points} error={history.error} machineName={status?.name ?? config?.name} />

      <section className="card">
        <div className="section-bar">
          <h2 className="section-title">What happened</h2>
          <Link to={`/machines/${machineId}/events`} className="link-more">
            All events →
          </Link>
        </div>
        <Events events={events} compact />
      </section>
      </div>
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
          <div className="wear-fill progress-fill" style={{ transform: `translateX(${pct - 100}%)` }} />
        </div>
      </div>
      <Link to={`/machines/${machineId}/settings`} className={`btn ${ready ? 'btn-primary' : 'btn-secondary'} btn-md`}>
        {ready ? 'Train model' : 'Model settings'}
      </Link>
    </section>
  );
}
