import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertsTable } from '../components/Alerts';
import { ControlPanel } from '../components/ControlPanel';
import { RadialGauge } from '../components/Gauges';
import { HealthChart } from '../components/HealthChart';
import { MachineTwin } from '../components/MachineTwin';
import { SensorChart } from '../components/SensorChart';
import { StatCard } from '../components/StatCard';
import { RANGES, useAlerts, useLimits, useMachineAlerts, useMachineHealth, type Range } from '../hooks/useData';
import { useWebSocket } from '../hooks/useWebSocket';
import { SENSORS } from '../types';

// Categorical slots 1-4, fixed per sensor so a sensor keeps its colour everywhere.
export const SENSOR_COLORS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)'];

export const MODE_BADGE: Record<string, { cls: string; icon: string; label: string }> = {
  normal: { cls: 'good', icon: '✓', label: 'Normal' },
  degrading: { cls: 'warning', icon: '▲', label: 'Degrading' },
  failed: { cls: 'critical', icon: '✕', label: 'Failed' },
};

/** "≈ 41 days" style duration. */
export function formatDuration(s: number): string {
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  if (s < 2 * 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} days`;
}

export function MachinePage() {
  const machineId = Number(useParams().id);
  const [range, setRange] = useState<Range>('live');
  const [showRaw, setShowRaw] = useState(true);
  const { readings, status, socketOpen } = useWebSocket(machineId);
  const { points, latest: health } = useMachineHealth(machineId, range);
  const limits = useLimits();
  const rangeMs = RANGES[range].ms;
  const alertsInRange = useMachineAlerts(machineId, rangeMs);
  const { alerts: openAlerts } = useAlerts(['active', 'acknowledged'], machineId);
  const names = useMemo(() => ({ [machineId]: status?.name ?? `Machine ${machineId}` }), [machineId, status?.name]);

  const latest = readings.at(-1);
  const live = socketOpen && !!status?.connected && status.available;
  const mode = status?.mode ? MODE_BADGE[status.mode] : undefined;
  const scorerDown = status?.scorer === 'down';
  const now = latest ? Date.parse(latest.ts) : Date.now();
  const sensorLimits = limits?.sensors;

  if (!Number.isInteger(machineId) || machineId <= 0) {
    return (
      <div className="card">
        Unknown machine. <Link to="/">Back to the fleet</Link>
      </div>
    );
  }

  const ttf = health?.ttfRealS;
  return (
    <>
      <header className="header">
        <div>
          <div className="crumbs small">
            <Link to="/">Fleet</Link> /
          </div>
          <h1>{status?.name ?? `Machine ${machineId}`}</h1>
        </div>
        <div className="badges">
          <span className={`badge ${live ? 'good' : 'critical'}`}>
            {live
              ? '● Live'
              : '✕ ' + (!socketOpen ? 'Backend offline' : status && !status.available ? 'Machine unavailable' : 'OPC UA server offline')}
          </span>
          {mode && (
            <span className={`badge ${mode.cls}`}>
              {mode.icon} {mode.label}
            </span>
          )}
          {scorerDown && <span className="badge critical">✕ Scoring unavailable</span>}
        </div>
      </header>

      <section className="kpis">
        <div className="card kpi-card kpi-gauge">
          <RadialGauge value={scorerDown ? null : health?.healthPct} size={120} />
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">Failure risk</div>
          <div className="kpi-value">
            {health?.failureRisk == null || scorerDown ? '—' : Math.round(health.failureRisk)}
            <span className="kpi-unit">%</span>
          </div>
          <div className="muted small">EWMA of health loss + rate of decline</div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">AI early warning</div>
          <div className={`kpi-flag ${health?.earlyWarning ? 'on' : ''}`}>
            {health?.earlyWarning == null ? '—' : health.earlyWarning ? '▲ Active' : '✓ None'}
          </div>
          <div className="muted small">
            Anomaly-model health {health?.ifHealth == null ? '—' : `${Math.round(health.ifHealth)} %`} (warns below 80 %)
          </div>
        </div>
        <div className="card kpi-card">
          <div className="kpi-label">Projected time to failure</div>
          <div className="kpi-value kpi-ttf">{ttf == null ? '—' : `≈ ${formatDuration(ttf)}`}</div>
          <div className="muted small">{ttf == null ? 'Shown while health is falling' : 'at real speed · estimate'}</div>
        </div>
      </section>

      <section className="machine-main">
        <MachineTwin health={health} reading={latest} scorerDown={scorerDown} />
        <div className="stack">
          <div className="range-row" role="group" aria-label="Time range">
            {(Object.keys(RANGES) as Range[]).map((r) => (
              <button key={r} className={r === range ? 'seg is-on' : 'seg'} aria-pressed={r === range} onClick={() => setRange(r)}>
                {RANGES[r].label}
              </button>
            ))}
          </div>
          <HealthChart points={points} alerts={alertsInRange} fromMs={now - rangeMs} toMs={now} showSeconds={range === 'live' || range === '30m'} />
        </div>
      </section>

      <section className="card">
        <div className="chart-title">Open alerts</div>
        <AlertsTable alerts={openAlerts} names={names} showMachine={false} emptyText="No open alerts on this machine." />
      </section>

      <section className="card raw">
        <button className="collapse" aria-expanded={showRaw} onClick={() => setShowRaw((v) => !v)}>
          {showRaw ? '▾' : '▸'} Raw sensors &amp; simulator control
        </button>
        {showRaw && (
          <div className="raw-body">
            <div className="stats">
              {SENSORS.map((s, i) => (
                <StatCard key={s.key} meta={s} limit={sensorLimits?.[s.key]} value={latest?.[s.key]} color={SENSOR_COLORS[i]} />
              ))}
            </div>
            <div className="main">
              <div className="charts">
                {SENSORS.map((s, i) => (
                  <SensorChart key={s.key} meta={s} limit={sensorLimits?.[s.key]} data={readings} color={SENSOR_COLORS[i]} />
                ))}
              </div>
              <ControlPanel machineId={machineId} status={status} />
            </div>
          </div>
        )}
      </section>

      <footer className="muted small">
        {latest ? `Last reading ${new Date(latest.ts).toLocaleTimeString()}` : 'Waiting for data…'}
        {latest && latest.quality > 0 && ' · quality: ' + (latest.quality === 1 ? 'uncertain' : 'bad')}
        {health?.modelVersion && ` · model ${health.modelVersion}`}
      </footer>
    </>
  );
}
