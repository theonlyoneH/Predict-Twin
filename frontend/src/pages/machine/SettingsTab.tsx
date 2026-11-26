import { useState } from 'react';
import { api } from '../../api';
import { IconRefresh, IconWarning } from '../../components/icons';
import { Button, useConfirm } from '../../components/ui';
import { useLimits } from '../../hooks/useData';
import type { useWebSocket } from '../../hooks/useWebSocket';
import { SENSORS } from '../../types';
import { MODE_BADGE } from '../MachinePage';

const SECONDS_TO_FAILURE_AT_1X = 180 * 24 * 3600;
const SPEEDS = [
  { label: 'Real time (~6 months to failure)', value: 1 },
  { label: 'Demo (~5 min to failure)', value: SECONDS_TO_FAILURE_AT_1X / 300 },
  { label: 'Fast (~1 min to failure)', value: SECONDS_TO_FAILURE_AT_1X / 60 },
];

export function SettingsTab({
  machineId,
  name,
  location,
  live,
}: {
  machineId: number;
  name: string;
  location: string | null;
  live: ReturnType<typeof useWebSocket>;
}) {
  const limits = useLimits();
  const { status } = live;
  return (
    <div className="settings-grid">
      <section className="card">
        <h2 className="section-title">Machine</h2>
        <dl className="details">
          <dt>Name</dt>
          <dd>{name}</dd>
          <dt>Location</dt>
          <dd>{location ?? '—'}</dd>
          <dt>Type</dt>
          <dd>Pump (simulated)</dd>
          <dt>OPC UA endpoint</dt>
          <dd className="mono">{status?.endpoint ?? '—'}</dd>
          <dt>Connection</dt>
          <dd>{status ? (status.connected ? (status.available ? 'Connected' : 'Server up, machine nodes missing') : 'Disconnected') : '—'}</dd>
          <dt>Scoring</dt>
          <dd>{status?.scorer === 'up' ? 'Running' : status?.scorer === 'down' ? 'Scoring service unreachable' : '—'}</dd>
        </dl>
        <p className="muted small">Editing machines and their sensors from here comes with the configurable-machines step.</p>
      </section>

      <section className="card">
        <h2 className="section-title">Sensors &amp; plant limits</h2>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Sensor</th>
                <th>Unit</th>
                <th className="num">Alarm</th>
                <th className="num">Clears at</th>
              </tr>
            </thead>
            <tbody>
              {SENSORS.map((s) => {
                const l = limits?.sensors[s.key];
                return (
                  <tr key={s.key}>
                    <td>{s.label}</td>
                    <td>{s.unit}</td>
                    <td className="num">{l ? `${l.op} ${l.value}` : '—'}</td>
                    <td className="num">{l ? `${l.op === '>' ? '<' : '>'} ${l.clear}` : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {limits && (
          <p className="muted small">
            AI alerts: health below {limits.ai.healthLow} % (warning) and {limits.ai.healthCritical} % (critical), failure risk above {limits.ai.riskHigh} %.
          </p>
        )}
      </section>

      <SimulationControls machineId={machineId} name={name} live={live} />
    </div>
  );
}

function SimulationControls({ machineId, name, live }: { machineId: number; name: string; live: ReturnType<typeof useWebSocket> }) {
  const { status } = live;
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const disabled = busy || !status?.connected || !status.available;
  const mode = status?.mode ? MODE_BADGE[status.mode] : undefined;

  const run = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await fn();
      setDone(label);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const speedValue = SPEEDS.find((s) => status?.speedFactor != null && Math.abs(s.value - status.speedFactor) < 1e-6);
  const wear = status?.wear;

  return (
    <section className="card sim-card">
      <div className="section-bar">
        <h2 className="section-title">Simulation controls</h2>
        {mode && (
          <span className={`badge ${mode.cls}`}>
            {mode.icon} {mode.label}
          </span>
        )}
      </div>
      <p className="muted small">These drive the simulator. A real machine would not have them.</p>

      <div className="sim-actions">
        <Button variant="primary" disabled={disabled || status?.mode === 'degrading'} onClick={() => run('Degradation started', () => api.setMode(machineId, 'degrading'))}>
          Start degrading
        </Button>
        <Button disabled={disabled || status?.mode === 'normal'} onClick={() => run('Wear paused', () => api.setMode(machineId, 'normal'))}>
          Pause wear
        </Button>
        <Button
          icon={<IconRefresh />}
          disabled={disabled}
          onClick={async () => {
            if (
              await confirm({
                title: `Replace the part on ${name}?`,
                body: 'Wear goes back to 0, the machine returns to normal mode and every open alert on it is resolved. Health recovers after about 30 s of new readings.',
                confirmLabel: 'Replace part',
              })
            )
              void run('Part replaced', () => api.reset(machineId));
          }}
        >
          Reset (replace part)
        </Button>
        <Button
          variant="danger"
          icon={<IconWarning />}
          disabled={disabled || status?.mode === 'failed'}
          onClick={async () => {
            if (
              await confirm({
                title: `Force ${name} to fail?`,
                body: 'Wear jumps to 100 % and readings become erratic. Critical alerts will fire. Use Reset afterwards.',
                confirmLabel: 'Force failure',
                danger: true,
              })
            )
              void run('Failure forced', () => api.setMode(machineId, 'failed'));
          }}
        >
          Force failure
        </Button>
      </div>

      <label className="field">
        <span>Wear speed</span>
        <select disabled={disabled} value={speedValue?.value ?? ''} onChange={(e) => run('Speed changed', () => api.setSpeed(machineId, Number(e.target.value)))}>
          {!speedValue && <option value="">{status?.speedFactor ? `custom (${status.speedFactor}×)` : '—'}</option>}
          {SPEEDS.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </select>
      </label>

      {wear != null && (
        <div className="wear">
          <div className="wear-head">
            <span>Hidden wear (simulator ground truth)</span>
            <span className="wear-val">{(wear * 100).toFixed(0)} %</span>
          </div>
          <div className="wear-track" role="meter" aria-label="Hidden wear" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(wear * 100)}>
            <div className="wear-fill" style={{ width: `${wear * 100}%` }} />
          </div>
          <div className="muted small">Not visible on a real machine; the model never sees it.</div>
        </div>
      )}
      <div aria-live="polite" className="small">
        {error && <span className="error">✕ {error}</span>}
        {done && !error && <span className="ok">✓ {done}</span>}
      </div>
    </section>
  );
}
