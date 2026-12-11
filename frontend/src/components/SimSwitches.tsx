import { useState } from 'react';
import { api } from '../api';
import type { MachineStatus } from '../types';

interface Switch {
  key: string;
  label: string;
  /** Knob value that means "healthy" (Pi under-voltage is inverted). */
  healthy: boolean;
  fault: string;
  repair: string;
}

const SWITCHES: Record<string, Switch[]> = {
  'raspberry-pi-4b': [
    { key: 'fanOk', label: 'Cooling fan', healthy: true, fault: 'Break the fan', repair: 'Fix the fan' },
    { key: 'underVoltage', label: 'Power supply', healthy: false, fault: 'Use a weak charger', repair: 'Restore supply' },
  ],
  'pcb-sensor': [
    { key: 'regulatorOk', label: '3.3 V regulator', healthy: true, fault: 'Fail regulator', repair: 'Replace regulator' },
    { key: 'sensorOk', label: 'Sensor connector', healthy: true, fault: 'Loosen connector', repair: 'Reseat connector' },
  ],
  'laser-distance': [
    { key: 'lensClean', label: 'Lens', healthy: true, fault: 'Get the lens dirty', repair: 'Clean lens' },
    { key: 'laserOk', label: 'Laser diode', healthy: true, fault: 'Age the diode', repair: 'Replace diode' },
  ],
  'ultrasonic-level': [
    { key: 'faceClean', label: 'Transducer face', healthy: true, fault: 'Fog the face', repair: 'Wipe the face' },
    { key: 'transducerOk', label: 'Transducer', healthy: true, fault: 'Age the transducer', repair: 'Replace transducer' },
  ],
};

export const hasSimSwitches = (profile: string | undefined, simulated: boolean | undefined) =>
  !!simulated && !!profile && (profile in SWITCHES || profile === 'pump');

/** Compact fault-injection panel for simulated machines (shown beside the 3D twin). */
export function SimSwitches({ machineId, profile, status }: { machineId: number; profile: string; status: MachineStatus | null }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const disabled = !status?.connected || !status.available;
  const run = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const rows =
    profile === 'pump'
      ? [
          {
            id: 'wear',
            label: 'Bearing',
            ok: status?.mode === 'normal' || status?.mode == null,
            state: status?.mode === 'failed' ? 'Failed' : status?.mode === 'degrading' ? `Wearing · ${Math.round((status.wear ?? 0) * 100)} %` : 'OK',
            action: status?.mode === 'normal' ? 'Start wear' : 'Replace bearing',
            fn: () => (status?.mode === 'normal' ? api.setMode(machineId, 'degrading') : api.reset(machineId)),
          },
        ]
      : (SWITCHES[profile] ?? []).map((s) => {
          const raw = status?.knobs?.[s.key];
          const val = typeof raw === 'boolean' ? raw : s.healthy;
          const ok = val === s.healthy;
          return { id: s.key, label: s.label, ok, state: ok ? 'OK' : 'Faulty', action: ok ? s.fault : s.repair, fn: () => api.knob(machineId, s.key, !val) };
        });

  return (
    <div className="sim-switches">
      <div className="side-title">
        Inject a fault <span className="muted">· simulated</span>
      </div>
      {rows.map((r) => (
        <div key={r.id} className="sim-switch">
          <span className={`dot dot-${r.ok ? 'good' : 'critical'}`} aria-hidden />
          <span className="sim-switch-label">
            {r.label}
            <span className={`sim-switch-state ${r.ok ? '' : 'is-bad'}`}>{r.state}</span>
          </span>
          <button className={`btn btn-sm ${r.ok ? 'btn-danger-soft' : 'btn-primary'}`} disabled={disabled || busy != null} onClick={() => run(r.id, r.fn)}>
            {busy === r.id ? '…' : r.action}
          </button>
        </div>
      ))}
      {err && <div className="small error">✕ {err}</div>}
      <div className="muted small">Faults build up over a few minutes. Watch the part change colour and the AI warn before the limits trip.</div>
    </div>
  );
}
