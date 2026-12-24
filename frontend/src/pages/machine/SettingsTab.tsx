import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api';
import { IconRefresh, IconWarning } from '../../components/icons';
import { Button, Skeleton, useConfirm } from '../../components/ui';
import { useFleet, useModelInfo } from '../../hooks/useData';
import type { useWebSocket } from '../../hooks/useWebSocket';
import type { MachineConfig } from '../../types';
import { timeAgo } from '../../util';
import { MODE_BADGE, PROFILE_LABEL } from '../MachinePage';
import { SimSwitches } from '../../components/SimSwitches';
import { TwinBuilder } from '../../components/TwinBuilder';

const SECONDS_TO_FAILURE_AT_1X = 180 * 24 * 3600;
const SPEEDS = [
  { label: 'Real time (~6 months to failure)', value: 1 },
  { label: 'Demo (~5 min to failure)', value: SECONDS_TO_FAILURE_AT_1X / 300 },
  { label: 'Fast (~1 min to failure)', value: SECONDS_TO_FAILURE_AT_1X / 60 },
];
const KIND_LABEL = { opcua: 'OPC UA', modbus: 'Modbus TCP', iotcore: 'ifm IoT Core (JSON)' } as const;

function addressText(a: Record<string, unknown>): string {
  if (typeof a.nodeId === 'string') return a.nodeId;
  if (a.register != null) {
    const bits = a.bitLength != null ? ` bits ${a.bitOffset ?? 0}+${a.bitLength}` : '';
    return `${a.table ?? 'holding'} ${a.register} (${a.type ?? 'int16'})${bits}`;
  }
  if (a.port != null) return `port ${a.port} bits ${a.bitOffset}+${a.bitLength}${a.signed ? ' signed' : ''}`;
  return JSON.stringify(a);
}

export function SettingsTab({
  machineId,
  live,
  config,
  reloadConfig,
}: {
  machineId: number;
  live: ReturnType<typeof useWebSocket>;
  config: MachineConfig | null;
  reloadConfig: () => void;
}) {
  const { status } = live;
  const confirm = useConfirm();
  const nav = useNavigate();
  const { reload: reloadFleet } = useFleet();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!config) return <Skeleton height={320} />;
  const sensors = [...config.sensors].sort((a, b) => a.sort - b.sort);

  const toggleEnabled = async () => {
    if (
      config.enabled &&
      !(await confirm({
        title: `Disable ${config.name}?`,
        body: 'It stops being read and scored, and disappears from the fleet page. History and settings are kept; you can enable it again from Machines.',
        confirmLabel: 'Disable',
      }))
    )
      return;
    setBusy(true);
    try {
      await api.updateMachine(machineId, { enabled: !config.enabled });
      reloadConfig();
      reloadFleet();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (
      !(await confirm({
        title: `Delete ${config.name}?`,
        body: 'This deletes the machine with all of its readings, health scores, alerts and events. It cannot be undone.',
        confirmLabel: 'Delete machine',
        danger: true,
      }))
    )
      return;
    setBusy(true);
    try {
      await api.deleteMachine(machineId);
      reloadFleet();
      nav('/machines');
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="settings-grid">
      <section className="card">
        <div className="section-bar">
          <h2 className="section-title">Machine</h2>
          <Link className="btn btn-secondary btn-sm admin-only" to={`/machines/${machineId}/edit`}>
            Edit machine &amp; sensors
          </Link>
        </div>
        <dl className="details">
          <dt>Name</dt>
          <dd>{config.name}</dd>
          <dt>Location</dt>
          <dd>{config.location ?? '—'}</dd>
          <dt>Type</dt>
          <dd>
            {PROFILE_LABEL[config.profile] ?? config.profile}
            {config.simulated ? ' (simulated)' : ''}
          </dd>
          <dt>Connection</dt>
          <dd>
            {status?.connectionName ?? '—'}
            {status?.connectionKind && <span className="muted"> · {KIND_LABEL[status.connectionKind]}</span>}
            <div className="mono">{status?.endpoint ?? ''}</div>
          </dd>
          <dt>State</dt>
          <dd>
            {!config.enabled
              ? 'Disabled'
              : status
                ? status.connected
                  ? status.available
                    ? `Reading · last value ${timeAgo(status.lastReadingAt)}`
                    : 'Connected, but this machine’s values cannot be read'
                  : 'Device not reachable'
                : '—'}
          </dd>
        </dl>
        <div className="row-actions start admin-only">
          <Button size="sm" disabled={busy} onClick={toggleEnabled}>
            {config.enabled ? 'Disable' : 'Enable'}
          </Button>
          <Button size="sm" variant="ghost" className="danger-text" disabled={busy} onClick={remove}>
            Delete…
          </Button>
        </div>
        {error && <div className="banner banner-error">✕ {error}</div>}
      </section>

      <ModelCard machineId={machineId} name={config.name} />

      <TwinBuilder
        config={config}
        onChanged={() => {
          reloadConfig();
          reloadFleet();
        }}
      />

      <section className="card span-2">
        <div className="section-bar">
          <h2 className="section-title">Sensors &amp; limits</h2>
          <span className="muted small">{sensors.length} sensors</span>
        </div>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Sensor</th>
                <th>Key</th>
                <th>Read from</th>
                <th>Unit</th>
                <th className="num">Alarm</th>
                <th className="num">Clears at</th>
                <th>In model</th>
              </tr>
            </thead>
            <tbody>
              {sensors.map((s) => (
                <tr key={s.key}>
                  <td>
                    {s.label}
                    {s.kind === 'flag' && <span className="muted small"> · flag</span>}
                  </td>
                  <td className="mono">{s.key}</td>
                  <td className="mono">{addressText(s.address)}</td>
                  <td>{s.unit || '—'}</td>
                  <td className="num">{s.limitOp ? `${s.limitOp} ${s.limitValue}` : '—'}</td>
                  <td className="num">{s.limitOp ? `${s.limitOp === '>' ? '≤' : '≥'} ${s.limitClear}` : '—'}</td>
                  <td>{s.modelFeature && s.kind !== 'flag' ? '✓' : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {config.simulated && config.profile === 'pump' && <PumpSimControls machineId={machineId} name={config.name} live={live} />}
      {config.simulated && config.profile === 'raspberry-pi-4b' && <PiSimControls machineId={machineId} live={live} />}
      {config.simulated && (config.profile === 'pcb-sensor' || config.profile === 'laser-distance' || config.profile === 'ultrasonic-level') && (
        <section className="card sim-card operator-only">
          <SimSwitches machineId={machineId} profile={config.profile} status={live.status} />
        </section>
      )}
    </div>
  );
}

function ModelCard({ machineId, name }: { machineId: number; name: string }) {
  const { info, reload } = useModelInfo(machineId);
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  if (!info) {
    return (
      <section className="card">
        <Skeleton height={140} />
      </section>
    );
  }
  const pct = Math.min(100, (100 * info.baseline.rows) / Math.max(1, info.baseline.neededRows));
  const ready = info.status === 'ready';
  const train = async () => {
    if (
      !(await confirm({
        title: `Train the model for ${name}?`,
        body: `It learns what normal looks like from the ${info.baseline.rows.toLocaleString()} good readings collected${info.baseline.since ? ' since the last reset' : ''}. Only train while the machine is healthy and running as usual.`,
        confirmLabel: 'Train model',
      }))
    )
      return;
    setBusy(true);
    setMsg(null);
    try {
      const r = await api.train(machineId);
      const rep = r.report as Record<string, number>;
      setMsg({
        ok: true,
        text: `Trained ${r.model_version} on ${rep.rows_train?.toLocaleString()} rows. Check on held-out healthy data: lowest health ${rep.holdout_health_min?.toFixed(0) ?? '—'} %, ${rep.holdout_samples_below_80 ?? 0} samples below 80 %.`,
      });
      reload();
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <div className="section-bar">
        <h2 className="section-title">Health model</h2>
        <span className={`badge ${ready ? 'good' : info.status === 'untrained' ? 'learning' : ''}`}>
          {ready ? '✓ Scoring' : info.status === 'untrained' ? '… Learning' : '— Unknown'}
        </span>
      </div>
      {ready ? (
        <p className="small">
          Model <span className="mono">{info.version}</span>
          {info.pretrained && info.version?.startsWith('v') ? ' (shipped pump model, trained on pipeline data)' : ''} uses{' '}
          {info.features.length} sensors: {info.features.join(', ')}.
        </p>
      ) : (
        <p className="small">
          No model yet. It learns this machine’s normal behaviour from its own data: no failure examples needed. Collect at least{' '}
          {info.baseline.minutes} minutes of normal operation, then train.
        </p>
      )}
      <div className="wear">
        <div className="wear-head">
          <span>Healthy data collected{info.baseline.since ? ' since last reset' : ''}</span>
          <span className="wear-val">
            {Math.round(info.baseline.rows / 60)} / {info.baseline.minutes} min
          </span>
        </div>
        <div className="wear-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
          <div className="wear-fill progress-fill" style={{ transform: `translateX(${pct - 100}%)` }} />
        </div>
      </div>
      {info.help && <p className="muted small">{info.help}</p>}
      <div className="row-actions start admin-only">
        <Button variant={ready ? 'secondary' : 'primary'} disabled={busy || info.baseline.rows < 300} onClick={train}>
          {busy ? 'Training…' : ready ? 'Retrain model' : 'Train model'}
        </Button>
        {info.baseline.rows < 300 && <span className="muted small">Needs at least 5 minutes of data.</span>}
      </div>
      {msg && <div className={`banner ${msg.ok ? 'banner-ok' : 'banner-error'}`}>{msg.ok ? '✓ ' : '✕ '}{msg.text}</div>}
    </section>
  );
}

function useRun() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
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
  const feedback = (
    <div aria-live="polite" className="small">
      {error && <span className="error">✕ {error}</span>}
      {done && !error && <span className="ok">✓ {done}</span>}
    </div>
  );
  return { busy, run, feedback };
}

function PumpSimControls({ machineId, name, live }: { machineId: number; name: string; live: ReturnType<typeof useWebSocket> }) {
  const { status } = live;
  const confirm = useConfirm();
  const { busy, run, feedback } = useRun();
  const disabled = busy || !status?.connected || !status.available;
  const mode = status?.mode ? MODE_BADGE[status.mode] : undefined;
  const speedValue = SPEEDS.find((s) => status?.speedFactor != null && Math.abs(s.value - status.speedFactor) < 1e-6);
  const wear = status?.wear;

  return (
    <section className="card sim-card operator-only">
      <div className="section-bar">
        <h2 className="section-title">Simulation controls</h2>
        <span className="spacer" />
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
            <div className="wear-fill" style={{ transform: `translateX(${Math.min(100, wear * 100) - 100}%)` }} />
          </div>
          <div className="muted small">Not visible on a real machine; the model never sees it.</div>
        </div>
      )}
      {feedback}
    </section>
  );
}

function PiSimControls({ machineId, live }: { machineId: number; live: ReturnType<typeof useWebSocket> }) {
  const { status } = live;
  const { busy, run, feedback } = useRun();
  const disabled = busy || !status?.connected || !status.available;
  const k = status?.knobs ?? {};
  const fanOk = k.fanOk !== false;
  const target = typeof k.targetLoad === 'number' ? (k.targetLoad as number) : -1;
  const uv = k.underVoltage === true;
  return (
    <section className="card sim-card operator-only">
      <div className="section-bar">
        <h2 className="section-title">Simulated Pi controls</h2>
        <span className={`badge ${fanOk ? 'good' : 'critical'}`}>{fanOk ? '✓ Fan working' : '✕ Fan broken'}</span>
      </div>
      <p className="muted small">
        This Pi is the agent’s <span className="mono">--simulate</span> mode. On a real Pi you would unplug the fan or use a weak charger instead.
      </p>
      <div className="sim-actions">
        <Button variant={fanOk ? 'secondary' : 'primary'} disabled={disabled} onClick={() => run(fanOk ? 'Fan stopped' : 'Fan running', () => api.knob(machineId, 'fanOk', !fanOk))}>
          {fanOk ? 'Break the fan' : 'Fix the fan'}
        </Button>
        <Button disabled={disabled} onClick={() => run(uv ? 'Power supply OK' : 'Weak power supply', () => api.knob(machineId, 'underVoltage', !uv))}>
          {uv ? 'Restore power supply' : 'Use a weak charger'}
        </Button>
      </div>
      <label className="field">
        <span>CPU load</span>
        <select disabled={disabled} value={target} onChange={(e) => run('Load changed', () => api.knob(machineId, 'targetLoad', Number(e.target.value)))}>
          <option value={-1}>Automatic cycle (0-100 % every 12 min)</option>
          {[0, 25, 50, 75, 100].map((l) => (
            <option key={l} value={l}>
              {l} %
            </option>
          ))}
        </select>
      </label>
      {feedback}
    </section>
  );
}
