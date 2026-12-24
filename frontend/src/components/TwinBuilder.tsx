/**
 * Settings → Digital twin: build a machine's 3D twin yourself.
 *
 *   1. 3D model: automatic from the sensors (procedural), upload a .glb from any generator / CAD export,
 *      or generate one from a description or a photo (Meshy API, when MESHY_API_KEY is set on the backend).
 *   2. Parts: which sensors make up each part; on a 3D model, click to place each part's marker.
 */
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import type { MachineConfig, TwinInfo, TwinPartKind, TwinPartSpec } from '../types';
import { Button, Segmented, Skeleton, useConfirm } from './ui';
import { buildParts } from './twin3d/parts';
import { snapshotSaver } from './twin3d/snapshot';
import { useAuth } from '../auth';

const Twin3D = lazy(() => import('./twin3d/Twin3D'));

const KINDS: { value: TwinPartKind; label: string }[] = [
  { value: 'thermal', label: 'Thermal (heatsink)' },
  { value: 'rotating', label: 'Rotating (motor, bearing)' },
  { value: 'electrical', label: 'Electrical (cabinet)' },
  { value: 'fluid', label: 'Fluid (tank, pipe)' },
  { value: 'controller', label: 'Controller' },
  { value: 'measurement', label: 'Measurement (sensor head)' },
  { value: 'environment', label: 'Environment' },
  { value: 'generic', label: 'Other' },
];
const BUILTIN_LABEL: Record<string, string> = { pump: 'electric motor', pi: 'Raspberry Pi 4B', pcb: 'sensor PCB', laser: 'laser distance sensor', level: 'ultrasonic level sensor' };

const GENERATORS = [
  { name: 'Hunyuan3D-2', href: 'https://huggingface.co/spaces/tencent/Hunyuan3D-2', note: 'photo → 3D, free demo (Tencent, Hugging Face)' },
  { name: 'TRELLIS', href: 'https://github.com/microsoft/TRELLIS', note: 'photo/text → 3D, open source (Microsoft)' },
  { name: 'Meshy', href: 'https://www.meshy.ai', note: 'text/photo → 3D, web app and API' },
  { name: 'Tripo', href: 'https://www.tripo3d.ai', note: 'text/photo → 3D' },
  { name: 'Hyper3D Rodin', href: 'https://hyper3d.ai', note: 'text/photo → 3D' },
  { name: 'Sketchfab', href: 'https://sketchfab.com/search?features=downloadable&type=models', note: 'ready-made models (check the licence)' },
];

type Source = 'auto' | 'upload' | 'ai';

function sourceText(info: TwinInfo): string {
  if (info.twin !== 'generated') return `Built-in ${BUILTIN_LABEL[info.twin] ?? info.twin} model`;
  const m = info.spec?.model;
  if (!m) return 'Built automatically from the sensors';
  if (m.source === 'upload') return `Uploaded model · ${m.label}`;
  return `Generated ${m.source === 'local' ? 'on your GPU' : m.source === 'meshy' ? 'by Meshy' : `by ${m.source}`} · ${m.label}`;
}

/** Shrink a photo to ≤ 1024 px and return it as a JPEG data URI (keeps uploads small). */
async function photoDataUri(file: File): Promise<string> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 1024 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k);
  c.height = Math.round(bmp.height * k);
  c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.9);
}

const newId = (name: string, taken: Set<string>) => {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^[^a-z]+|_+$/g, '')
      .slice(0, 24) || 'part';
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}_${i}`;
  return id;
};

export function TwinBuilder({ config, onChanged }: { config: MachineConfig; onChanged: () => void }) {
  const confirm = useConfirm();
  const [info, setInfo] = useState<TwinInfo | null>(null);
  const { can } = useAuth();
  const [draft, setDraft] = useState<TwinPartSpec[]>([]);
  const [dirty, setDirty] = useState(false);
  const [tab, setTab] = useState<Source>('auto');
  const [placing, setPlacing] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [prompt, setPrompt] = useState(config.description || config.name);
  const [photo, setPhoto] = useState<{ uri: string; name: string } | null>(null);
  const [gen, setGen] = useState<'local' | 'meshy'>('local');
  const fileRef = useRef<HTMLInputElement>(null);

  const apply = (t: TwinInfo, resetDraft = true) => {
    setInfo(t);
    if (resetDraft) {
      setDraft(t.spec?.parts ?? []);
      setDirty(false);
      setPlacing(null);
    }
  };

  useEffect(() => {
    api.twin(config.id).then((t) => {
      apply(t);
      setTab(t.job?.state === 'running' ? 'ai' : t.spec?.model ? (t.spec.model.source === 'upload' ? 'upload' : 'ai') : 'auto');
      setGen(!t.generators.local && t.generators.meshy ? 'meshy' : 'local');
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.id]);

  // poll a running generation job; reload everything when it finishes
  const running = info?.job?.state === 'running';
  useEffect(() => {
    if (!running) return;
    const t = setInterval(async () => {
      const next = await api.twin(config.id).catch(() => null);
      if (!next) return;
      if (next.job?.state !== 'running') {
        apply(next);
        onChanged();
        setMsg(next.job?.state === 'done' ? { ok: true, text: '3D model generated. Now place each part on it.' } : { ok: false, text: next.job?.message ?? 'Generation failed' });
      } else setInfo(next);
    }, 3000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, config.id]);

  useEffect(() => {
    if (!placing) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setPlacing(null);
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [placing]);

  const previewSpec = useMemo(() => (info?.spec ? { ...info.spec, parts: draft } : null), [info, draft]);
  const previewParts = useMemo(
    () => buildParts({ twin: 'generated', sensors: config.sensors, values: {}, health: null, scored: false, spec: previewSpec }),
    [config.sensors, previewSpec],
  );

  if (!info) {
    return (
      <section className="card span-2">
        <Skeleton height={200} />
      </section>
    );
  }

  const act = async (fn: () => Promise<TwinInfo>, ok?: string) => {
    setBusy(true);
    setMsg(null);
    try {
      apply(await fn());
      onChanged();
      if (ok) setMsg({ ok: true, text: ok });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const generated = info.twin === 'generated' && !!info.spec;
  const hasModel = !!info.spec?.model;
  /** The local generator also accepts a description alone (text -> picture -> 3D). */
  const localText = !!info?.generators.local?.inputs?.includes('text');
  const builtinAvailable = !!info.builtin && info.builtin in BUILTIN_LABEL;

  if (!generated) {
    return (
      <section className="card span-2 twin-builder">
        <div className="section-bar">
          <h2 className="section-title">Digital twin</h2>
          <span className="badge">{sourceText(info)}</span>
        </div>
        <p className="small">
          This machine uses the hand-built 3D model for its type. You can replace it with your own: a model built from its sensors, a
          .glb you upload, or one generated from a description or photo.
        </p>
        <div className="row-actions start">
          <Button disabled={busy} onClick={() => act(() => api.twinUse(config.id, 'generated'), 'Switched to a generated twin')}>
            Build my own twin
          </Button>
        </div>
        {msg && <div className={`banner ${msg.ok ? 'banner-ok' : 'banner-error'}`}>{msg.ok ? '✓ ' : '✕ '}{msg.text}</div>}
      </section>
    );
  }

  const update = (id: string, patch: Partial<TwinPartSpec>) => {
    setDraft((d) => d.map((p) => (p.id === id ? { ...p, ...patch } : p)));
    setDirty(true);
  };
  const toggleSensor = (id: string, key: string) => {
    // a sensor belongs to one part
    setDraft((d) =>
      d.map((p) => {
        const has = p.sensors.includes(key);
        if (p.id === id) return { ...p, sensors: has ? p.sensors.filter((k) => k !== key) : [...p.sensors, key] };
        return has ? { ...p, sensors: p.sensors.filter((k) => k !== key) } : p;
      }),
    );
    setDirty(true);
  };
  const addPart = () => {
    const id = newId('part', new Set(draft.map((p) => p.id)));
    setDraft((d) => [...d, { id, name: `Part ${d.length + 1}`, kind: 'generic', what: '', sensors: [], anchor: null, nodes: [] }]);
    setDirty(true);
  };
  const removePart = (id: string) => {
    setDraft((d) => d.filter((p) => p.id !== id));
    setDirty(true);
  };
  const onPlace = (partId: string, anchor: [number, number, number], node: string | null) => {
    update(partId, { anchor, nodes: node ? [node] : [] });
    setPlacing(null);
    setSelected(partId);
  };

  const unassigned = config.sensors.filter((s) => !draft.some((p) => p.sensors.includes(s.key)));
  const placingName = draft.find((p) => p.id === placing)?.name;

  const upload = async (f: File | undefined) => {
    if (!f) return;
    if (!/\.glb$/i.test(f.name)) {
      setMsg({ ok: false, text: 'Pick a .glb file (binary glTF). Convert .gltf / .obj / .fbx / .stl / STEP to .glb first (e.g. in Blender).' });
      return;
    }
    await act(() => api.uploadTwinModel(config.id, f), `${f.name} attached. Now place each part on it.`);
    if (fileRef.current) fileRef.current.value = '';
  };
  const generate = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const t = await api.generateTwin(config.id, { prompt: prompt.trim() || undefined, image: photo?.uri, generator: gen });
      setInfo(t);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card span-2 twin-builder">
      <div className="section-bar">
        <h2 className="section-title">Digital twin</h2>
        <span className="badge">{sourceText(info)}</span>
      </div>

      <div className="twin-src">
        <Segmented<Source>
          label="Where the 3D model comes from"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'auto', label: 'From sensors' },
            { value: 'upload', label: 'Upload 3D model' },
            { value: 'ai', label: 'Generate with AI' },
          ]}
        />

        {tab === 'auto' && (
          <div className="twin-src-body">
            <p className="small">
              A machine is assembled from its parts: one module per part, shaped by its kind. It works for any sensor set, offline, and follows
              the sensor list when you edit it.
            </p>
            <div className="row-actions start">
              {hasModel ? (
                <Button disabled={busy} onClick={() => act(() => api.deleteTwinModel(config.id), 'Using the model built from the sensors')}>
                  Remove the 3D model and use this
                </Button>
              ) : (
                <span className="muted small">✓ In use</span>
              )}
            </div>
          </div>
        )}

        {tab === 'upload' && (
          <div className="twin-src-body">
            <p className="small">
              Upload a <strong>.glb</strong> file (up to 60 MB): from a 3D generator, the manufacturer’s CAD model (STEP → .glb in FreeCAD or
              Blender), or a model library. Models made of several named parts are best: click a part to link it, and it changes colour with its
              sensors.
            </p>
            <div className="row-actions start">
              <input ref={fileRef} type="file" accept=".glb,model/gltf-binary" hidden onChange={(e) => upload(e.target.files?.[0])} />
              <Button variant="primary" disabled={busy} onClick={() => fileRef.current?.click()}>
                {busy ? 'Uploading…' : hasModel ? 'Replace .glb…' : 'Choose .glb…'}
              </Button>
            </div>
            <details className="gen-list">
              <summary className="small">Where to get a model</summary>
              <ul>
                {GENERATORS.map((g) => (
                  <li key={g.name} className="small">
                    <a href={g.href} target="_blank" rel="noreferrer">
                      {g.name}
                    </a>{' '}
                    <span className="muted">· {g.note}</span>
                  </li>
                ))}
              </ul>
            </details>
          </div>
        )}

        {tab === 'ai' && (
          <div className="twin-src-body">
            <Segmented<'local' | 'meshy'>
              label="Generator"
              value={gen}
              onChange={setGen}
              options={[
                { value: 'local', label: 'Your GPU · free' },
                { value: 'meshy', label: 'Meshy · paid' },
              ]}
            />
            {gen === 'local' &&
              (info.generators.local ? (
                <p className="small">
                  ✓ Running on <strong>{info.generators.local.gpu}</strong> with Hunyuan3D-2mini: free and unlimited. A clear photo of the machine
                  (one object, plain background) gives the most faithful shape
                  {localText ? '; without a photo, the description is first painted into a picture on your GPU (text → 3D)' : ''}. The model comes
                  out as a clean grey shape; the twin colours it by part state.
                  {info.generators.local.busy && <span className="muted"> The GPU is busy with another model; yours will queue.</span>}
                </p>
              ) : (
                <div className="banner">
                  The local generator is not running. Start it with <span className="mono">npm run twin-gen</span> (first time:{' '}
                  <span className="mono">npm run twin-gen:install</span>), then reopen this tab. It needs an NVIDIA GPU with 6 GB+.
                </div>
              ))}
            {gen === 'meshy' && !info.generators.meshy && (
              <div className="banner">
                Meshy is a paid online service. Add <span className="mono">MESHY_API_KEY=…</span> to <span className="mono">backend/.env</span> and restart
                the backend, or use your GPU for free.
              </div>
            )}
            {(gen === 'meshy' || localText) && (
              <label className="field">
                <span>{gen === 'local' ? 'Describe the machine (used when there is no photo)' : 'Describe the machine'}</span>
                <textarea rows={2} maxLength={700} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="e.g. centrifugal water pump with blue electric motor on a steel base" />
              </label>
            )}
            <div className="row-actions start">
              <label className="btn btn-secondary btn-sm">
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  hidden
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (f) setPhoto({ uri: await photoDataUri(f), name: f.name });
                    e.target.value = '';
                  }}
                />
                <span>{photo ? 'Change photo' : gen === 'local' && !localText ? 'Choose a photo…' : 'Add a photo (optional)'}</span>
              </label>
              {photo && (
                <span className="photo-chip small">
                  <img src={photo.uri} alt="" /> {photo.name}
                  <button className="tool" aria-label="Remove photo" onClick={() => setPhoto(null)}>
                    ✕
                  </button>
                </span>
              )}
            </div>
            <p className="muted small">
              {gen === 'local'
                ? `Takes about 1-3 minutes on a laptop GPU (the very first run also downloads the model, ~3.8 GB${localText ? '; the first text-only run another ~2.5 GB' : ''}).`
                : 'A photo gives the most faithful shape; the text then only guides the texture. Takes 1-5 minutes and uses Meshy credits.'}
            </p>
            <div className="row-actions start">
              <Button
                variant="primary"
                disabled={busy || running || (gen === 'local' ? !info.generators.local || (!photo && !(localText && prompt.trim())) : !info.generators.meshy || (!prompt.trim() && !photo))}
                onClick={generate}
              >
                {running ? 'Generating…' : hasModel ? 'Generate a new model' : 'Generate 3D model'}
              </Button>
            </div>
            {info.job && (info.job.state === 'running' || info.job.state === 'failed') && (
              <div className="wear">
                <div className="wear-head">
                  <span>{info.job.message}</span>
                  <span className="wear-val">{info.job.state === 'running' ? `${info.job.progress} %` : 'failed'}</span>
                </div>
                {info.job.state === 'running' && (
                  <div className="wear-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={info.job.progress}>
                    <div className="wear-fill progress-fill" style={{ transform: `translateX(${Math.max(3, info.job.progress) - 100}%)` }} />
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <div className="twin-builder-body">
        <div className="twin3d-stage twin-builder-stage">
          <Suspense fallback={<div className="twin3d-loading">Loading 3D model…</div>}>
            {previewSpec && (
              <Twin3D
                twin="generated"
                machineId={config.id}
                spec={previewSpec}
                parts={previewParts}
                values={{}}
                selected={selected}
                onSelect={setSelected}
                placing={placing}
                onPlace={onPlace}
                onSnapshot={snapshotSaver(config.id, info?.spec, can('admin'), (t) => setInfo((cur) => (cur ? { ...cur, spec: cur.spec && t.spec ? { ...cur.spec, model: t.spec.model } : cur.spec } : cur)))}
              />
            )}
          </Suspense>
          {placing && (
            <div className="twin3d-badge placing-badge">
              Click on the model where <strong>{placingName}</strong> is · Esc to cancel
            </div>
          )}
        </div>

        <div className="twin-parts">
          <div className="side-title">
            Parts <span className="muted small">· {info.spec?.parts_mode === 'auto' && !dirty ? 'automatic' : 'edited'}</span>
          </div>
          <ul className="twin-part-list">
            {draft.map((p) => (
              <li key={p.id} className={`twin-part ${selected === p.id ? 'is-selected' : ''}`} onClick={() => setSelected(p.id)}>
                <div className={`twin-part-head ${hasModel ? 'no-shape' : ''}`}>
                  <input aria-label="Part name" value={p.name} maxLength={60} onChange={(e) => update(p.id, { name: e.target.value })} />
                  {!hasModel && (
                    <select aria-label="Shape" title="Module shape" value={p.kind} onChange={(e) => update(p.id, { kind: e.target.value as TwinPartKind })}>
                      {KINDS.map((k) => (
                        <option key={k.value} value={k.value}>
                          {k.label}
                        </option>
                      ))}
                    </select>
                  )}
                  <button className="tool" aria-label={`Remove ${p.name}`} onClick={() => removePart(p.id)} disabled={draft.length <= 1}>
                    ✕
                  </button>
                </div>
                <div className="sensor-chips" role="group" aria-label={`Sensors of ${p.name}`}>
                  {config.sensors.map((s) => (
                    <button key={s.key} className={`chip chip-sm ${p.sensors.includes(s.key) ? 'is-on' : ''}`} aria-pressed={p.sensors.includes(s.key)} onClick={() => toggleSensor(p.id, s.key)}>
                      {s.label}
                    </button>
                  ))}
                </div>
                {hasModel && (
                  <div className="twin-part-place small">
                    <Button size="sm" variant={placing === p.id ? 'primary' : 'secondary'} onClick={() => setPlacing(placing === p.id ? null : p.id)}>
                      {placing === p.id ? 'Click the model…' : p.anchor ? 'Move marker' : 'Place on model'}
                    </Button>
                    <span className="muted">{p.anchor ? `✓ placed${p.nodes?.length ? ` · linked to “${p.nodes[0]}”` : ''}` : 'not placed yet'}</span>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {unassigned.length > 0 && <p className="small warn-text">Not on the twin: {unassigned.map((s) => s.label).join(', ')}</p>}
          <div className="row-actions start">
            <Button size="sm" onClick={addPart} disabled={draft.length >= 40}>
              + Add part
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={async () => {
                if (
                  info.spec?.parts_mode === 'custom' &&
                  !(await confirm({ title: 'Regenerate the parts from the sensors?', body: 'Your own parts are replaced by automatic ones. Marker positions of parts that still exist are kept.', confirmLabel: 'Regenerate' }))
                )
                  return;
                await act(() => api.twinAuto(config.id), 'Parts regenerated from the sensors');
              }}
            >
              Regenerate from sensors
            </Button>
          </div>
        </div>
      </div>

      <div className="row-actions start">
        <Button variant="primary" disabled={busy || !dirty} onClick={() => act(() => api.saveTwinParts(config.id, draft), 'Twin saved')}>
          Save twin
        </Button>
        <Button variant="ghost" disabled={busy || !dirty} onClick={() => apply(info)}>
          Discard changes
        </Button>
        {builtinAvailable && (
          <Button variant="ghost" disabled={busy} onClick={() => act(() => api.twinUse(config.id, 'builtin'), 'Back to the built-in model')}>
            Use the built-in {BUILTIN_LABEL[info.builtin!]} model
          </Button>
        )}
      </div>
      {msg && <div className={`banner ${msg.ok ? 'banner-ok' : 'banner-error'}`}>{msg.ok ? '✓ ' : '✕ '}{msg.text}</div>}
    </section>
  );
}
