import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { HealthResult, LiveReading, MachineConfig, MachineStatus } from '../types';
import { useAuth } from '../auth';
import { hasSimSwitches, SimSwitches } from './SimSwitches';
import { snapshotSaver } from './twin3d/snapshot';
import { buildParts, featureLabel, HAS_3D, LEVEL_TEXT, twinKind, type Level } from './twin3d/parts';

const Twin3D = lazy(() => import('./twin3d/Twin3D'));

export { sigmaLevel } from './twin3d/parts';

interface Props {
  health: HealthResult | null;
  reading: LiveReading | undefined;
  scorerDown: boolean;
  config: MachineConfig | null;
  status?: MachineStatus | null;
  untrained?: boolean;
  /** The machine's state, on top of the panel. */
  head?: ReactNode;
}

const LEGEND: [Level, string][] = [
  ['good', 'normal'],
  ['warning', 'deviating'],
  ['critical', 'abnormal / over limit'],
];

export function MachineTwin({ health, reading, scorerDown, config, status = null, untrained = false, head }: Props) {
  const sensors = config?.sensors ?? [];
  const values = reading?.values ?? {};
  const scored = !scorerDown && !!health;
  const spec = config?.twinSpec ?? null;
  const { can } = useAuth();
  const twin = twinKind(config?.twin, spec);
  const parts = useMemo(() => buildParts({ twin, sensors, values, health, scored, spec }), [twin, sensors, values, health, scored, spec]);
  const [selected, setSelected] = useState<string | null>(null);
  const [labels, setLabels] = useState(true);
  const [spin, setSpin] = useState(false);
  const [resetKey, setResetKey] = useState(0);

  const waiting = scorerDown || (!health && !untrained);
  const learning = untrained && !scorerDown;
  const is3d = HAS_3D(twin);
  const sel = parts.find((p) => p.id === selected) ?? null;
  // Opening a part from the list removes the button that had focus: follow it into the details, and back.
  const fromList = useRef<string | null>(null);
  const sideRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const id = fromList.current;
    if (!id) return;
    if (selected) sideRef.current?.querySelector<HTMLElement>('.inspector .tool')?.focus({ preventScroll: true });
    else {
      sideRef.current?.querySelector<HTMLElement>(`[data-part="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
      fromList.current = null;
    }
  }, [selected]);
  const showSim = hasSimSwitches(config?.profile, config?.simulated) && config;

  return (
    <section className="card twin3d-card" aria-label="Digital twin">
      {head}
      <div className="chart-head">
        <div>
          <div className="chart-title">Digital twin</div>
          {is3d ? (
            <div className="muted small">Drag to rotate · scroll to zoom · click a part</div>
          ) : (
            <div className="muted small">Each tile is one sensor, coloured by its state</div>
          )}
        </div>
        <div className="twin3d-tools">
          <div className="legend small" aria-label="Colour key">
            {LEGEND.map(([l, t]) => (
              <span key={l}>
                <i className={`dot dot-${l}`} /> {t}
              </span>
            ))}
          </div>
          {is3d && (
            <div className="tool-group" role="group" aria-label="3D view">
              <button className={`tool ${labels ? 'is-on' : ''}`} aria-pressed={labels} onClick={() => setLabels((x) => !x)} title="Show part labels">
                Labels
              </button>
              <button className={`tool ${spin ? 'is-on' : ''}`} aria-pressed={spin} onClick={() => setSpin((x) => !x)} title="Turn the model slowly">
                Auto-rotate
              </button>
              <button className="tool" onClick={() => setResetKey((k) => k + 1)} title="Back to the starting view">
                Reset view
              </button>
            </div>
          )}
        </div>
      </div>

      {learning && <div className="twin-note">Colours come from plant limits and device flags until the model is trained.</div>}

      {is3d ? (
        <div className="twin3d-body">
          <div className={`twin3d-stage ${waiting ? 'is-waiting' : ''}`}>
            <Suspense fallback={<div className="twin3d-loading">Loading 3D model…</div>}>
              <Twin3D
                twin={twin}
                parts={parts}
                values={values}
                knobs={status?.knobs ?? {}}
                selected={selected}
                onSelect={setSelected}
                showLabels={labels}
                autoRotate={spin}
                resetKey={resetKey}
                machineId={config?.id}
                spec={spec}
                onSnapshot={snapshotSaver(config?.id, spec, can('admin'))}
              />
            </Suspense>
            {waiting && <div className="twin3d-badge">{scorerDown ? 'Scoring unavailable' : 'Waiting for the first health score…'}</div>}
          </div>

          <aside className={`twin3d-side ${sel ? `has-part lvl-${sel.level}` : ''}`}>
            <div className="twin3d-parts" key={sel?.id ?? 'list'} ref={sideRef}>
            {sel ? (
              <div className="inspector">
                <div className="inspector-head">
                  <span className={`dot dot-${sel.level === 'none' ? 'offline' : sel.level}`} aria-hidden />
                  <div className="inspector-name">{sel.name}</div>
                  <button className="tool" onClick={() => setSelected(null)} aria-label="Close part details">
                    ✕
                  </button>
                </div>
                <div className={`inspector-state lvl-${sel.level}`}>{LEVEL_TEXT[sel.level]}</div>
                {sel.what && <p className="small muted">{sel.what}</p>}
                <dl className="inspector-rows">
                  {sel.rows.map((r) => (
                    <div key={r.key}>
                      <dt>{r.label}</dt>
                      <dd>
                        <strong>{r.value}</strong>
                        {r.sigma != null && <span className="muted"> · {r.sigma.toFixed(1)} σ</span>}
                        {r.share != null && <span className="muted"> · {(r.share * 100).toFixed(0)} % of anomaly</span>}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            ) : (
              <div>
                <div className="side-title">Parts</div>
                <ul className="part-list">
                  {parts.map((p) => (
                    <li key={p.id}>
                      <button
                        className="part-btn"
                        data-part={p.id}
                        onClick={() => {
                          fromList.current = p.id;
                          setSelected(p.id);
                        }}
                      >
                        <span className={`dot dot-${p.level === 'none' ? 'offline' : p.level}`} aria-hidden />
                        <span className="part-name">{p.name}</span>
                        <span className="part-val">{p.rows[0]?.value}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            </div>
            {showSim && <SimSwitches machineId={config.id} profile={config.profile} status={status} />}
          </aside>
        </div>
      ) : (
        <div className="tile-grid" role="group" aria-label="Sensor tiles">
          {parts.map((pt) => (
            <div key={pt.id} className={`tile lvl-${pt.level}`}>
              <span className="tile-name">{pt.name}</span>
              <span className="tile-value">{pt.rows[0]?.value}</span>
              <span className="tile-meta">
                {pt.rows[0]?.sigma != null ? `${pt.rows[0].sigma!.toFixed(1)} σ` : LEVEL_TEXT[pt.level]}
                {pt.rows[0]?.share != null ? ` · ${(pt.rows[0].share! * 100).toFixed(0)} % of anomaly` : ''}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** How much each sensor adds to the anomaly score, largest first. */
export function Drivers({ health, config, untrained }: { health: HealthResult | null; config: MachineConfig | null; untrained: boolean }) {
  const contrib = untrained ? null : (health?.contributions ?? null);
  const sorted = contrib ? Object.entries(contrib).sort((a, b) => b[1] - a[1]) : [];
  return (
    <section className="card drivers">
      <div className="drivers-title">What&apos;s driving the anomaly</div>
      {sorted.length === 0 ? (
        <div className="muted small">{untrained ? 'Available once the model is trained.' : 'No contribution data.'}</div>
      ) : (
        sorted.slice(0, 8).map(([k, v]) => (
          <div key={k} className="driver-row">
            <span className="driver-name">{featureLabel(k, config?.sensors ?? [])}</span>
            <span className="driver-val">{(v * 100).toFixed(0)} %</span>
            <span className="driver-track" aria-hidden>
              <span className="driver-bar" style={{ transform: `translateX(${Math.max(1, v * 100) - 100}%)` }} />
            </span>
          </div>
        ))
      )}
    </section>
  );
}
