import { useState } from 'react';
import { api } from '../api';
import type { MachineStatus } from '../types';

const SECONDS_TO_FAILURE_AT_1X = 180 * 24 * 3600;
const SPEEDS = [
  { label: 'Real time (~6 months to failure)', value: 1 },
  { label: 'Demo (~5 min to failure)', value: SECONDS_TO_FAILURE_AT_1X / 300 },
  { label: 'Fast (~1 min to failure)', value: SECONDS_TO_FAILURE_AT_1X / 60 },
];

interface Props {
  machineId: number;
  status: MachineStatus | null;
}

export function ControlPanel({ machineId, status }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disabled = busy || !status?.connected;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const speedValue = SPEEDS.find((s) => status?.speedFactor != null && Math.abs(s.value - status.speedFactor) < 1e-6);
  const wear = status?.wear;

  return (
    <div className="card controls">
      <div className="chart-title">Simulator control</div>
      <div className="btn-row">
        <button disabled={disabled} onClick={() => run(() => api.setMode(machineId, 'degrading'))}>
          Start degrading
        </button>
        <button disabled={disabled} onClick={() => run(() => api.setMode(machineId, 'normal'))}>
          Pause wear
        </button>
        <button disabled={disabled} onClick={() => run(() => api.setMode(machineId, 'failed'))}>
          Force failure
        </button>
        <button className="primary" disabled={disabled} onClick={() => run(() => api.reset(machineId))}>
          Reset (replace part)
        </button>
      </div>
      <label className="speed">
        <span>Wear speed</span>
        <select
          disabled={disabled}
          value={speedValue?.value ?? ''}
          onChange={(e) => run(() => api.setSpeed(machineId, Number(e.target.value)))}
        >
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
          <div className="wear-track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(wear * 100)}>
            <div className="wear-fill" style={{ width: `${wear * 100}%` }} />
          </div>
          <div className="muted small">Not visible on a real machine. The model never sees it.</div>
        </div>
      )}
      {error && <div className="error">✕ {error}</div>}
    </div>
  );
}
