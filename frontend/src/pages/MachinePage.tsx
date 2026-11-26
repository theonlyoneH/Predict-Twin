import { Link, useParams } from 'react-router-dom';
import { ControlPanel } from '../components/ControlPanel';
import { SensorChart } from '../components/SensorChart';
import { StatCard } from '../components/StatCard';
import { useWebSocket } from '../hooks/useWebSocket';
import { FALLBACK_LIMITS, SENSORS } from '../types';

// Categorical slots 1-4, fixed per sensor so a sensor keeps its colour everywhere.
export const SENSOR_COLORS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)'];

export const MODE_BADGE: Record<string, { cls: string; icon: string; label: string }> = {
  normal: { cls: 'good', icon: '✓', label: 'Normal' },
  degrading: { cls: 'warning', icon: '▲', label: 'Degrading' },
  failed: { cls: 'critical', icon: '✕', label: 'Failed' },
};

export function MachinePage() {
  const machineId = Number(useParams().id);
  const { readings, status, socketOpen } = useWebSocket(machineId);
  const latest = readings.at(-1);
  const live = socketOpen && !!status?.connected && status.available;
  const mode = status?.mode ? MODE_BADGE[status.mode] : undefined;
  const limits = FALLBACK_LIMITS;

  if (!Number.isInteger(machineId) || machineId <= 0) {
    return (
      <div className="card">
        Unknown machine. <Link to="/">Back to the fleet</Link>
      </div>
    );
  }

  return (
    <>
      <header className="header">
        <div>
          <h1>{status?.name ?? `Machine ${machineId}`}</h1>
          <div className="muted">Live OPC UA telemetry</div>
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
        </div>
      </header>

      <section className="stats">
        {SENSORS.map((s, i) => (
          <StatCard key={s.key} meta={s} limit={limits[s.key]} value={latest?.[s.key]} color={SENSOR_COLORS[i]} />
        ))}
      </section>

      <section className="main">
        <div className="charts">
          {SENSORS.map((s, i) => (
            <SensorChart key={s.key} meta={s} limit={limits[s.key]} data={readings} color={SENSOR_COLORS[i]} />
          ))}
        </div>
        <ControlPanel machineId={machineId} status={status} />
      </section>

      <footer className="muted small">
        {latest ? `Last reading ${new Date(latest.ts).toLocaleTimeString()}` : 'Waiting for data…'}
        {latest && latest.quality > 0 && ' · quality: ' + (latest.quality === 1 ? 'uncertain' : 'bad')}
      </footer>
    </>
  );
}
