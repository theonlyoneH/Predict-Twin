import { ControlPanel } from './components/ControlPanel';
import { SensorChart } from './components/SensorChart';
import { StatCard } from './components/StatCard';
import { useWebSocket } from './hooks/useWebSocket';
import { SENSORS } from './types';

const MACHINE_ID = 1;
// Categorical slots 1-4, fixed per sensor so a sensor keeps its colour everywhere.
const SENSOR_COLORS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)'];

const MODE_BADGE: Record<string, { cls: string; icon: string; label: string }> = {
  normal: { cls: 'good', icon: '✓', label: 'Normal' },
  degrading: { cls: 'warning', icon: '▲', label: 'Degrading' },
  failed: { cls: 'critical', icon: '✕', label: 'Failed' },
};

export default function App() {
  const { readings, status, socketOpen } = useWebSocket(MACHINE_ID);
  const latest = readings.at(-1);
  const live = socketOpen && !!status?.connected;
  const mode = status?.mode ? MODE_BADGE[status.mode] : undefined;

  return (
    <div className="page">
      <header className="header">
        <div>
          <h1>Predict-Twin</h1>
          <div className="muted">Machine M1 · live OPC UA telemetry</div>
        </div>
        <div className="badges">
          <span className={`badge ${live ? 'good' : 'critical'}`}>
            {live ? '● Live' : '✕ ' + (socketOpen ? 'OPC UA server offline' : 'Backend offline')}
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
          <StatCard key={s.key} meta={s} value={latest?.[s.key]} color={SENSOR_COLORS[i]} />
        ))}
      </section>

      <section className="main">
        <div className="charts">
          {SENSORS.map((s, i) => (
            <SensorChart key={s.key} meta={s} data={readings} color={SENSOR_COLORS[i]} />
          ))}
        </div>
        <ControlPanel machineId={MACHINE_ID} status={status} />
      </section>

      <footer className="muted small">
        {latest ? `Last reading ${new Date(latest.ts).toLocaleTimeString()}` : 'Waiting for data…'}
        {latest && latest.quality > 0 && ' · quality: ' + (latest.quality === 1 ? 'uncertain' : 'bad')}
        {' · '}Health score & failure risk arrive in phase 2.
      </footer>
    </div>
  );
}
