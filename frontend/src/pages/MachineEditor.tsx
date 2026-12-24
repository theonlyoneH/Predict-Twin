/**
 * Add-machine wizard (/machines/new) and machine editor (/machines/:id/edit).
 * Steps: 1 Type -> 2 Name & connection -> 3 Sensors -> 4 Review -> (new machines) 5 Digital twin (optional:
 * check the auto-generated twin, upload a .glb or generate one from a photo; the machine already exists here).
 */
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { IconCheck, IconChevronRight, IconChip, IconFolder, IconPlus, IconPump, IconSearch, IconSensor, IconX } from '../components/icons';
import { PageHeader } from '../components/Shell';
import { Button, EmptyState, Skeleton } from '../components/ui';
const TwinBuilder = lazy(() => import('../components/TwinBuilder').then((m) => ({ default: m.TwinBuilder })));
import { useConnections, useFleet, useProfiles } from '../hooks/useData';
import type { BrowseNode, Connection, ConnectionKind, MachineConfig, Profile, SensorConfig } from '../types';

const KIND_LABEL: Record<ConnectionKind, string> = { opcua: 'OPC UA', modbus: 'Modbus TCP', iotcore: 'ifm IoT Core (JSON)' };
const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;

type Draft = Omit<SensorConfig, 'sort'> & { _id: number };
let nextId = 1;

function toKey(s: string): string {
  const k = s
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return (/^[a-z]/.test(k) ? k : `s_${k}`).slice(0, 40) || 'sensor';
}

function blankAddress(kind: ConnectionKind | null): Record<string, unknown> {
  if (kind === 'modbus') return { table: 'holding', register: 0, type: 'int16' };
  if (kind === 'iotcore') return { port: 1, bitOffset: 0, bitLength: 16 };
  return { nodeId: 'ns=1;s=' };
}

function fromProfile(p: Profile, prefix: string): Draft[] {
  return p.sensors.map((s) => ({
    _id: nextId++,
    key: s.key,
    label: s.label,
    unit: s.unit ?? '',
    digits: s.digits ?? 1,
    kind: s.kind ?? 'analog',
    address: Object.fromEntries(Object.entries(s.address).map(([k, v]) => [k, typeof v === 'string' ? v.replace('{prefix}', prefix) : v])),
    modelFeature: s.modelFeature ?? s.kind !== 'flag',
    limitOp: s.limitOp ?? null,
    limitValue: s.limitValue ?? null,
    limitClear: s.limitClear ?? null,
    twinPart: s.twinPart ?? null,
  }));
}

export function MachineEditor() {
  const params = useParams();
  const editId = params.id ? Number(params.id) : null;
  const nav = useNavigate();
  const profiles = useProfiles();
  const { connections, reload: reloadConnections } = useConnections();
  const { reload: reloadFleet } = useFleet();

  const [step, setStep] = useState(editId ? 2 : 1);
  // which way the wizard last moved, for the direction its content comes in from
  const [seenStep, setSeenStep] = useState(step);
  const [dir, setDir] = useState('');
  if (step !== seenStep) {
    setDir(step > seenStep ? 'is-next' : 'is-prev');
    setSeenStep(step);
  }
  const [existing, setExisting] = useState<MachineConfig | null>(null);
  /** The machine just created (step 5). */
  const [created, setCreated] = useState<MachineConfig | null>(null);
  const [profileId, setProfileId] = useState<string>('');
  const [name, setName] = useState('');
  const [location, setLocation] = useState('');
  const [prefix, setPrefix] = useState('');
  const [connId, setConnId] = useState<number | 'new' | null>(null);
  const [newConn, setNewConn] = useState<{ name: string; kind: ConnectionKind; config: Record<string, unknown> }>({ name: '', kind: 'opcua', config: {} });
  const [simulated, setSimulated] = useState(false);
  const [wearRate, setWearRate] = useState(1);
  const [sensors, setSensors] = useState<Draft[]>([]);
  const [sensorsFromPrefix, setSensorsFromPrefix] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const profile = profiles?.find((p) => p.id === profileId);
  const conn = typeof connId === 'number' ? connections?.find((c) => c.id === connId) : undefined;
  const kind: ConnectionKind | null = connId === 'new' ? newConn.kind : (conn?.kind ?? profile?.connectionKind ?? null);
  const usesPrefix = !!profile?.sensors.some((s) => typeof s.address.nodeId === 'string' && String(s.address.nodeId).includes('{prefix}'));

  // Edit mode: load the machine.
  useEffect(() => {
    if (!editId) return;
    api
      .machineConfig(editId)
      .then((m) => {
        setExisting(m);
        setProfileId(m.profile);
        setName(m.name);
        setLocation(m.location ?? '');
        setPrefix(m.opcPrefix ?? '');
        setConnId(m.connectionId);
        setSimulated(m.simulated);
        setSensors(m.sensors.sort((a, b) => a.sort - b.sort).map((s) => ({ ...s, _id: nextId++ })));
        setSensorsFromPrefix('__edit__');
      })
      .catch((e: Error) => setError(e.message));
  }, [editId]);

  const pickProfile = (p: Profile) => {
    setProfileId(p.id);
    setPrefix(p.defaultPrefix ?? '');
    setSensors([]);
    setSensorsFromPrefix(null);
    setSimulated(false);
    const matching = connections?.filter((c) => !p.connectionKind || c.kind === p.connectionKind) ?? [];
    if (matching.length) setConnId(matching[0].id);
    else {
      setConnId('new');
      const k = p.connectionKind ?? 'opcua';
      setNewConn({
        name: `${p.name.split(' (')[0]} connection`,
        kind: k,
        config: k === 'opcua' ? { endpoint: p.defaultEndpoint ?? 'opc.tcp://' } : { ...(p.defaultConnection ?? {}) },
      });
    }
    setStep(2);
  };

  // Entering the sensor step: build the list from the profile (with the node prefix) unless edited already.
  const goToSensors = async () => {
    setError(null);
    if (!name.trim()) return setError('Give the machine a name.');
    if (!/^[A-Za-z][A-Za-z0-9 _-]{0,39}$/.test(name.trim())) return setError('Name: letters, digits, space, - or _, starting with a letter.');
    if (usesPrefix && !/^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(prefix || (simulated ? name : ''))) return setError('Node prefix: letters, digits, - or _.');
    if (connId === 'new') {
      setBusy(true);
      try {
        const c = await api.createConnection(newConn);
        reloadConnections();
        setConnId(c.id);
      } catch (e) {
        setBusy(false);
        return setError((e as Error).message);
      }
      setBusy(false);
    } else if (connId == null) return setError('Pick a connection.');
    const pfx = prefix || (simulated ? name.trim().replace(/[^A-Za-z0-9_-]/g, '_') : '');
    if (profile && sensorsFromPrefix !== '__edit__' && (sensorsFromPrefix === null || sensorsFromPrefix !== pfx)) {
      setSensors(fromProfile(profile, pfx));
      setSensorsFromPrefix(pfx);
    }
    setStep(3);
  };

  const submit = async () => {
    setError(null);
    setBusy(true);
    const body = {
      name: name.trim(),
      location: location.trim() || null,
      profile: profileId || 'custom',
      connectionId: typeof connId === 'number' ? connId : null,
      simulated,
      opcPrefix: usesPrefix || simulated ? prefix || name.trim().replace(/[^A-Za-z0-9_-]/g, '_') : null,
      wearRate,
      sensors: sensors.map(({ _id, ...s }, i) => ({ ...s, sort: i })),
    };
    try {
      const m = editId ? await api.updateMachine(editId, body) : await api.createMachine(body);
      reloadFleet();
      if (editId) nav(`/machines/${m.id}/settings`);
      else {
        setCreated(m);
        setBusy(false);
        setStep(5);
      }
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  if (!profiles || !connections || (editId && !existing && !error)) return <Skeleton height={400} />;

  const steps = editId ? ['Type', 'Name & connection', 'Sensors', 'Review'] : ['Type', 'Name & connection', 'Sensors', 'Review', 'Digital twin'];
  return (
    <>
      <PageHeader
        back={editId ? `/machines/${editId}/settings` : '/machines'}
        crumbs={[{ label: 'Machines', to: '/machines' }, { label: editId ? `Edit ${existing?.name ?? ''}` : 'Add machine' }]}
        title={editId ? `Edit ${existing?.name ?? 'machine'}` : 'Add a machine'}
        subtitle={profile ? profile.name : 'Choose what kind of machine it is'}
      />
      <ol className="stepper" aria-label="Steps">
        {steps.map((s, i) => (
          <li key={s} className={i + 1 === step ? 'is-current' : i + 1 < step ? 'is-done' : ''} aria-current={i + 1 === step ? 'step' : undefined}>
            <span className="step-num">{i + 1 < step ? <IconCheck size={14} /> : i + 1}</span>
            {s}
          </li>
        ))}
      </ol>
      {error && (
        <div className="banner banner-error" role="alert">
          ✕ {error}
        </div>
      )}

      <div key={step} className={`step-panel ${dir}`}>
      {step === 1 && (
        <section className="profile-grid">
          {profiles.map((p) => (
            <button key={p.id} className={`card profile-card ${p.id === profileId ? 'is-on' : ''}`} onClick={() => pickProfile(p)}>
              <span className="profile-icon" aria-hidden>
                {p.id === 'pump' ? <IconPump /> : p.id.startsWith('raspberry') ? <IconChip /> : p.id === 'pcb-sensor' || p.id === 'laser-distance' || p.id === 'ultrasonic-level' ? <IconSensor /> : <IconPlus />}
              </span>
              <span className="profile-name">{p.name}</span>
              <span className="profile-desc">{p.description}</span>
              <span className="profile-meta">
                {p.connectionKind ? KIND_LABEL[p.connectionKind] : 'Any connection'} · {p.sensors.length ? `${p.sensors.length} sensors preset` : 'you add the sensors'}
              </span>
              <span className="profile-go">
                Choose <IconChevronRight size={16} />
              </span>
            </button>
          ))}
        </section>
      )}

      {step === 2 && profile && (
        <section className="card form-card">
          <div className="form-grid">
            <label className="field">
              <span>Machine name *</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder={profile.id === 'raspberry-pi-4b' ? 'PI1' : 'M4'} autoFocus />
            </label>
            <label className="field">
              <span>Location</span>
              <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Line A – Bay 2" />
            </label>
          </div>

          <h3 className="form-h">Connection</h3>
          <ConnectionPicker
            connections={connections.filter((c) => !profile.connectionKind || c.kind === profile.connectionKind)}
            fixedKind={profile.connectionKind}
            value={connId}
            onChange={setConnId}
            draft={newConn}
            onDraft={setNewConn}
            locked={!!editId && false}
          />

          {profile.simulatable && kind === 'opcua' && !editId && (
            <label className="check-row">
              <input
                type="checkbox"
                checked={simulated}
                onChange={(e) => {
                  const on = e.target.checked;
                  setSimulated(on);
                  // A new simulated pump gets its own node prefix (its name). Keeping the profile's default ("M1")
                  // would point it at the existing M1 on the simulator.
                  const dflt = profile.defaultPrefix ?? '';
                  if (on && prefix === dflt) setPrefix('');
                  else if (!on && prefix === '') setPrefix(dflt);
                }}
              />
              <span>
                <strong>Create a new simulated pump</strong> on the Predict-Twin simulator behind this connection
                <span className="muted small"> (it gets Start degrading / Reset controls)</span>
              </span>
            </label>
          )}
          {simulated && !editId && (
            <label className="field narrow">
              <span>Wear rate (1 = ~5 min to failure at demo speed)</span>
              <input type="number" min={0.2} max={5} step={0.1} value={wearRate} onChange={(e) => setWearRate(Number(e.target.value))} />
            </label>
          )}
          {(usesPrefix || simulated) && (
            <label className="field narrow">
              <span>OPC UA node prefix</span>
              <input value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder={simulated ? name || 'M4' : (profile.defaultPrefix ?? 'M1')} />
              <span className="muted small">Node IDs become ns=1;s=&lt;prefix&gt;.Temperature … {profile.addressHelp ? '' : ''}</span>
            </label>
          )}

          <div className="form-actions">
            {!editId && (
              <Button variant="ghost" onClick={() => setStep(1)}>
                Back
              </Button>
            )}
            <Button variant="primary" disabled={busy} onClick={goToSensors}>
              {busy ? 'Saving connection…' : 'Next: sensors'}
            </Button>
          </div>
        </section>
      )}

      {step === 3 && (
        <SensorStep
          kind={kind}
          sensors={sensors}
          setSensors={setSensors}
          help={profile?.addressHelp}
          connectionId={typeof connId === 'number' ? connId : null}
          onBack={() => setStep(2)}
          onNext={() => {
            const err = checkSensors(sensors);
            if (err) return setError(err);
            setError(null);
            setStep(4);
          }}
        />
      )}

      {step === 4 && (
        <section className="card form-card">
          <h3 className="form-h">Review</h3>
          <dl className="details">
            <dt>Name</dt>
            <dd>{name}</dd>
            <dt>Type</dt>
            <dd>
              {profile?.name ?? 'Custom'}
              {simulated ? ' · new simulated pump' : ''}
            </dd>
            <dt>Connection</dt>
            <dd>
              {conn ? `${conn.name} · ${KIND_LABEL[conn.kind]}` : '—'}
              {conn?.address && <div className="mono">{conn.address}</div>}
            </dd>
            <dt>Sensors</dt>
            <dd>
              {sensors.length} ({sensors.filter((s) => s.modelFeature && s.kind !== 'flag').length} used by the model,{' '}
              {sensors.filter((s) => s.limitOp).length} with a plant limit)
            </dd>
            <dt>Health model</dt>
            <dd>
              {profile?.model.pretrained && profileId === 'pump'
                ? 'Uses the shipped pump model straight away.'
                : `Starts in learning mode: collect ~${profile?.model.baselineMinutes ?? 30} min of normal operation, then click Train model in Settings.`}
            </dd>
          </dl>
          <div className="form-actions">
            <Button variant="ghost" onClick={() => setStep(3)}>
              Back
            </Button>
            <Button variant="primary" disabled={busy} onClick={submit}>
              {busy ? 'Saving…' : editId ? 'Save changes' : 'Create machine'}
            </Button>
          </div>
        </section>
      )}

      {step === 5 && created && (
        <div className="stack">
          <div className="banner banner-ok" role="status">
            ✓ {created.name} was created and is being read. Optional last step: check its 3D twin. Each part lights up from
            its own sensors; you can upload a 3D model or make one from a photo, or skip this and do it later in Settings.
          </div>
          <Suspense fallback={<Skeleton height={360} />}>
            <TwinBuilder config={created} onChanged={() => void api.machineConfig(created.id).then(setCreated).catch(() => undefined)} />
          </Suspense>
          <div className="form-actions">
            <Button variant="ghost" onClick={() => nav(`/machines/${created.id}`)}>
              Skip for now
            </Button>
            <Button variant="primary" onClick={() => nav(`/machines/${created.id}`)}>
              Finish
            </Button>
          </div>
        </div>
      )}
      </div>
    </>
  );
}

function checkSensors(sensors: Draft[]): string | null {
  if (!sensors.length) return 'Add at least one sensor.';
  const seen = new Set<string>();
  for (const s of sensors) {
    if (!KEY_RE.test(s.key)) return `Sensor "${s.label || s.key}": key must be lower_case letters, digits or _ and start with a letter.`;
    if (seen.has(s.key)) return `The key "${s.key}" is used twice.`;
    seen.add(s.key);
    if (s.limitOp && (s.limitValue == null || Number.isNaN(s.limitValue))) return `Sensor "${s.label}": enter the alarm value or remove the limit.`;
  }
  if (!sensors.some((s) => s.modelFeature && s.kind !== 'flag')) return 'Mark at least one analog sensor as "use in model".';
  return null;
}

// ---- connection picker ------------------------------------------------------------------------

function ConnectionPicker({
  connections,
  fixedKind,
  value,
  onChange,
  draft,
  onDraft,
}: {
  connections: Connection[];
  fixedKind: ConnectionKind | null;
  value: number | 'new' | null;
  onChange: (v: number | 'new') => void;
  draft: { name: string; kind: ConnectionKind; config: Record<string, unknown> };
  onDraft: (d: { name: string; kind: ConnectionKind; config: Record<string, unknown> }) => void;
  locked?: boolean;
}) {
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const target = value === 'new' ? draft : connections.find((c) => c.id === value);

  const runTest = async () => {
    if (!target) return;
    setTesting(true);
    setTest(null);
    try {
      const r = await api.testConnection({ kind: target.kind, config: target.config });
      if (!r.ok) setTest({ ok: false, text: r.error ?? 'failed' });
      else if (r.nodes) setTest({ ok: true, text: `Connected. Objects: ${r.nodes.map((n) => n.displayName).slice(0, 12).join(', ') || '(none)'}` });
      else if (r.registers) setTest({ ok: true, text: `Connected. Registers 0-${r.registers.length - 1}: ${r.registers.join(', ')}` });
      else if (r.ports) setTest({ ok: true, text: `Connected. Ports with process data: ${Object.entries(r.ports).map(([p, h]) => `${p}: ${h}`).join(' · ') || 'none'}` });
      else setTest({ ok: true, text: 'Connected.' });
    } catch (e) {
      setTest({ ok: false, text: (e as Error).message });
    } finally {
      setTesting(false);
    }
  };

  const setCfg = (k: string, v: unknown) => onDraft({ ...draft, config: { ...draft.config, [k]: v } });

  return (
    <div className="stack">
      <div className="conn-options" role="radiogroup" aria-label="Connection">
        {connections.map((c) => (
          <label key={c.id} className={`conn-option ${value === c.id ? 'is-on' : ''}`}>
            <input type="radio" name="conn" checked={value === c.id} onChange={() => onChange(c.id)} />
            <span>
              <strong>{c.name}</strong> <span className="muted small">· {KIND_LABEL[c.kind]}</span>
              <span className="mono small block">{c.address}</span>
            </span>
          </label>
        ))}
        <label className={`conn-option ${value === 'new' ? 'is-on' : ''}`}>
          <input type="radio" name="conn" checked={value === 'new'} onChange={() => onChange('new')} />
          <span>
            <strong>New connection…</strong>
          </span>
        </label>
      </div>

      {value === 'new' && (
        <div className="form-grid">
          <label className="field">
            <span>Connection name</span>
            <input value={draft.name} onChange={(e) => onDraft({ ...draft, name: e.target.value })} placeholder="Raspberry Pi in lab" />
          </label>
          <label className="field">
            <span>Protocol</span>
            <select value={draft.kind} disabled={!!fixedKind} onChange={(e) => onDraft({ ...draft, kind: e.target.value as ConnectionKind, config: {} })}>
              {(Object.keys(KIND_LABEL) as ConnectionKind[]).map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          {draft.kind === 'opcua' && (
            <>
              <label className="field span-2">
                <span>Endpoint URL</span>
                <input value={String(draft.config.endpoint ?? '')} onChange={(e) => setCfg('endpoint', e.target.value)} placeholder="opc.tcp://192.168.1.50:4840/UA/PredictTwin" />
              </label>
              <label className="field">
                <span>Security</span>
                <select
                  value={String(draft.config.securityMode ?? '')}
                  onChange={(e) => {
                    const mode = e.target.value;
                    onDraft({
                      ...draft,
                      config: { ...draft.config, securityMode: mode || undefined, securityPolicy: mode === 'None' ? 'None' : mode ? (draft.config.securityPolicy && draft.config.securityPolicy !== 'None' ? draft.config.securityPolicy : 'Basic256Sha256') : undefined },
                    });
                  }}
                >
                  <option value="">Backend default</option>
                  <option value="None">None (no encryption)</option>
                  <option value="Sign">Sign</option>
                  <option value="SignAndEncrypt">Sign &amp; encrypt (recommended)</option>
                </select>
              </label>
              <label className="field">
                <span>Security policy</span>
                <select
                  value={String(draft.config.securityPolicy ?? '')}
                  disabled={!draft.config.securityMode || draft.config.securityMode === 'None'}
                  onChange={(e) => setCfg('securityPolicy', e.target.value)}
                >
                  {!draft.config.securityMode && <option value="">Backend default</option>}
                  {draft.config.securityMode === 'None' && <option value="None">None</option>}
                  <option value="Basic256Sha256">Basic256Sha256</option>
                  <option value="Aes128_Sha256_RsaOaep">Aes128_Sha256_RsaOaep</option>
                  <option value="Aes256_Sha256_RsaPss">Aes256_Sha256_RsaPss</option>
                </select>
              </label>
              <label className="field">
                <span>User name (optional)</span>
                <input autoComplete="off" value={String(draft.config.username ?? '')} onChange={(e) => setCfg('username', e.target.value)} placeholder="anonymous" />
              </label>
              <label className="field">
                <span>Password</span>
                <input type="password" autoComplete="new-password" value={String(draft.config.password ?? '')} disabled={!draft.config.username} onChange={(e) => setCfg('password', e.target.value)} />
              </label>
            </>
          )}
          {draft.kind === 'modbus' && (
            <>
              <label className="field">
                <span>Host / IP</span>
                <input value={String(draft.config.host ?? '')} onChange={(e) => setCfg('host', e.target.value)} placeholder="192.168.1.250" />
              </label>
              <label className="field">
                <span>Port</span>
                <input type="number" value={Number(draft.config.port ?? 502)} onChange={(e) => setCfg('port', Number(e.target.value))} />
              </label>
              <label className="field">
                <span>Unit id</span>
                <input type="number" value={Number(draft.config.unitId ?? 1)} onChange={(e) => setCfg('unitId', Number(e.target.value))} />
              </label>
              <label className="field">
                <span>Poll every (ms)</span>
                <input type="number" value={Number(draft.config.pollMs ?? 1000)} onChange={(e) => setCfg('pollMs', Number(e.target.value))} />
              </label>
            </>
          )}
          {draft.kind === 'iotcore' && (
            <>
              <label className="field">
                <span>Master URL</span>
                <input value={String(draft.config.baseUrl ?? '')} onChange={(e) => setCfg('baseUrl', e.target.value)} placeholder="http://192.168.1.250" />
              </label>
              <label className="field">
                <span>Poll every (ms)</span>
                <input type="number" value={Number(draft.config.pollMs ?? 1000)} onChange={(e) => setCfg('pollMs', Number(e.target.value))} />
              </label>
            </>
          )}
        </div>
      )}
      <div className="row-actions start">
        <Button size="sm" disabled={testing || !target} onClick={runTest}>
          {testing ? 'Testing…' : 'Test connection'}
        </Button>
        {test && <span className={`small ${test.ok ? 'ok' : 'error'}`}>{test.ok ? '✓ ' : '✕ '}{test.text}</span>}
      </div>
    </div>
  );
}

// ---- sensors ----------------------------------------------------------------------------------------

function SensorStep({
  kind,
  sensors,
  setSensors,
  help,
  connectionId,
  onBack,
  onNext,
}: {
  kind: ConnectionKind | null;
  sensors: Draft[];
  setSensors: (f: (s: Draft[]) => Draft[]) => void;
  help?: string;
  connectionId: number | null;
  onBack: () => void;
  onNext: () => void;
}) {
  const [browsing, setBrowsing] = useState(false);
  const update = (id: number, patch: Partial<Draft>) => setSensors((ss) => ss.map((s) => (s._id === id ? { ...s, ...patch } : s)));
  const setAddr = (id: number, k: string, v: unknown) =>
    setSensors((ss) => ss.map((s) => (s._id === id ? { ...s, address: { ...s.address, [k]: v === '' ? undefined : v } } : s)));
  const add = (partial: Partial<Draft> = {}) =>
    setSensors((ss) => [
      ...ss,
      {
        _id: nextId++,
        key: partial.key ?? `sensor_${ss.length + 1}`,
        label: partial.label ?? `Sensor ${ss.length + 1}`,
        unit: '',
        digits: 1,
        kind: 'analog',
        address: partial.address ?? blankAddress(kind),
        modelFeature: true,
        limitOp: null,
        limitValue: null,
        limitClear: null,
        twinPart: null,
        ...partial,
      },
    ]);
  const num = (v: string) => (v === '' ? null : Number(v));

  return (
    <section className="card form-card">
      <div className="section-bar">
        <h3 className="form-h">Sensors ({sensors.length})</h3>
        <div className="bar-actions">
          {kind === 'opcua' && connectionId != null && (
            <Button size="sm" icon={<IconSearch size={16} />} onClick={() => setBrowsing((b) => !b)}>
              {browsing ? 'Close browser' : 'Browse server'}
            </Button>
          )}
          <Button size="sm" onClick={() => add()}>
            + Add sensor
          </Button>
        </div>
      </div>
      {help && <p className="muted small">{help}</p>}
      {browsing && connectionId != null && (
        <OpcBrowser
          connectionId={connectionId}
          existing={new Set(sensors.map((s) => String(s.address.nodeId ?? '')))}
          onPick={(n) => add({ key: toKey(n.displayName || n.browseName.replace(/^\d+:/, '')), label: n.displayName, address: { nodeId: n.nodeId } })}
        />
      )}

      {sensors.length === 0 ? (
        <EmptyState title="No sensors yet">Add sensors by hand{kind === 'opcua' ? ' or browse the server and click values' : ''}.</EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="data-table sensor-edit">
            <thead>
              <tr>
                <th>Label / key</th>
                <th>Read from ({kind ? KIND_LABEL[kind] : '—'})</th>
                <th>Unit · digits</th>
                <th>Alarm limit (op · value · clears at)</th>
                <th>Type</th>
                <th>Model</th>
                <th>
                  <span className="sr-only">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {sensors.map((s) => (
                <tr key={s._id}>
                  <td>
                    <input aria-label="Label" value={s.label} onChange={(e) => update(s._id, { label: e.target.value })} />
                    <input aria-label="Key" className={`mono small ${KEY_RE.test(s.key) ? '' : 'invalid'}`} value={s.key} onChange={(e) => update(s._id, { key: e.target.value })} />
                  </td>
                  <td>
                    {kind === 'opcua' && (
                      <input aria-label="NodeId" className="mono" value={String(s.address.nodeId ?? '')} onChange={(e) => setAddr(s._id, 'nodeId', e.target.value)} />
                    )}
                    {kind === 'modbus' && (
                      <div className="addr-grid">
                        <select aria-label="Table" value={String(s.address.table ?? 'holding')} onChange={(e) => setAddr(s._id, 'table', e.target.value)}>
                          <option value="holding">holding</option>
                          <option value="input">input</option>
                        </select>
                        <input aria-label="Register" type="number" min={0} value={Number(s.address.register ?? 0)} onChange={(e) => setAddr(s._id, 'register', Number(e.target.value))} />
                        <select aria-label="Type" value={String(s.address.type ?? 'int16')} onChange={(e) => setAddr(s._id, 'type', e.target.value)}>
                          {['int16', 'uint16', 'int32', 'uint32', 'float32'].map((t) => (
                            <option key={t}>{t}</option>
                          ))}
                        </select>
                        <input aria-label="Scale" type="number" step="any" placeholder="scale" value={(s.address.scale as number) ?? ''} onChange={(e) => setAddr(s._id, 'scale', num(e.target.value))} />
                      </div>
                    )}
                    {kind === 'iotcore' && (
                      <div className="addr-grid">
                        <input aria-label="Port" type="number" min={1} max={16} title="port" value={Number(s.address.port ?? 1)} onChange={(e) => setAddr(s._id, 'port', Number(e.target.value))} />
                        <input aria-label="Bit offset" type="number" min={0} title="bit offset" value={Number(s.address.bitOffset ?? 0)} onChange={(e) => setAddr(s._id, 'bitOffset', Number(e.target.value))} />
                        <input aria-label="Bit length" type="number" min={1} max={64} title="bit length" value={Number(s.address.bitLength ?? 16)} onChange={(e) => setAddr(s._id, 'bitLength', Number(e.target.value))} />
                        <input aria-label="Scale" type="number" step="any" placeholder="scale" value={(s.address.scale as number) ?? ''} onChange={(e) => setAddr(s._id, 'scale', num(e.target.value))} />
                        <label className="mini-check">
                          <input type="checkbox" checked={!!s.address.signed} onChange={(e) => setAddr(s._id, 'signed', e.target.checked)} /> signed
                        </label>
                      </div>
                    )}
                  </td>
                  <td>
                    <div className="addr-grid two">
                      <input aria-label="Unit" value={s.unit} onChange={(e) => update(s._id, { unit: e.target.value })} placeholder="unit" />
                      <input aria-label="Digits" type="number" min={0} max={4} value={s.digits} onChange={(e) => update(s._id, { digits: Number(e.target.value) })} />
                    </div>
                  </td>
                  <td>
                    <div className="addr-grid">
                      <select aria-label="Limit" value={s.limitOp ?? ''} onChange={(e) => update(s._id, { limitOp: (e.target.value || null) as Draft['limitOp'] })}>
                        <option value="">none</option>
                        <option value=">">&gt;</option>
                        <option value="<">&lt;</option>
                      </select>
                      <input aria-label="Alarm value" type="number" step="any" disabled={!s.limitOp} value={s.limitValue ?? ''} onChange={(e) => update(s._id, { limitValue: num(e.target.value) })} />
                      <input aria-label="Clears at" type="number" step="any" disabled={!s.limitOp} placeholder="= alarm" value={s.limitClear ?? ''} onChange={(e) => update(s._id, { limitClear: num(e.target.value) })} />
                    </div>
                  </td>
                  <td>
                    <select aria-label="Type" value={s.kind} onChange={(e) => update(s._id, { kind: e.target.value as Draft['kind'], modelFeature: e.target.value === 'flag' ? false : s.modelFeature })}>
                      <option value="analog">value</option>
                      <option value="flag">flag (0/1)</option>
                    </select>
                  </td>
                  <td className="center">
                    <input type="checkbox" aria-label="Use in model" disabled={s.kind === 'flag'} checked={s.modelFeature && s.kind !== 'flag'} onChange={(e) => update(s._id, { modelFeature: e.target.checked })} />
                  </td>
                  <td>
                    <button className="icon-btn" aria-label={`Remove ${s.label}`} onClick={() => setSensors((ss) => ss.filter((x) => x._id !== s._id))}>
                      <IconX size={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="form-actions">
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button variant="primary" onClick={onNext}>
          Next: review
        </Button>
      </div>
    </section>
  );
}

function OpcBrowser({ connectionId, existing, onPick }: { connectionId: number; existing: Set<string>; onPick: (n: BrowseNode) => void }) {
  const [path, setPath] = useState<{ nodeId: string | undefined; name: string }[]>([{ nodeId: undefined, name: 'Objects' }]);
  const [nodes, setNodes] = useState<BrowseNode[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cur = path[path.length - 1];
  useEffect(() => {
    setNodes(null);
    setError(null);
    api
      .browse(connectionId, cur.nodeId)
      .then(setNodes)
      .catch((e: Error) => setError(e.message));
  }, [connectionId, cur.nodeId]);
  const shown = useMemo(() => (nodes ?? []).filter((n) => n.nodeClass !== 'Method'), [nodes]);
  return (
    <div className="browser">
      <nav className="crumbs" aria-label="Server path">
        {path.map((p, i) => (
          <span key={i}>
            <button className="link-btn inline" onClick={() => setPath(path.slice(0, i + 1))}>
              {p.name}
            </button>
            {i < path.length - 1 && <span className="crumb-sep" aria-hidden="true">/</span>}
          </span>
        ))}
      </nav>
      {error && <div className="error small">✕ {error}</div>}
      {!nodes && !error && <Skeleton height={80} />}
      {nodes && shown.length === 0 && <div className="muted small">Nothing here.</div>}
      <ul className="browse-list">
        {shown.map((n) => (
          <li key={n.nodeId}>
            {n.nodeClass === 'Object' ? (
              <button className="browse-item" onClick={() => setPath([...path, { nodeId: n.nodeId, name: n.displayName }])}>
                <span className="browse-name">
                  <IconFolder size={16} /> {n.displayName}
                </span>
                <IconChevronRight size={14} />
              </button>
            ) : (
              <div className="browse-item var">
                <span>
                  {n.displayName} <span className="muted small mono">{n.nodeId}</span>
                </span>
                <span className="muted small">{n.dataType ? `${n.dataType} = ${String(n.value).slice(0, 16)}` : ''}</span>
                {existing.has(n.nodeId) ? (
                  <span className="ok small">✓ added</span>
                ) : (
                  <Button size="sm" onClick={() => onPick(n)}>
                    Add
                  </Button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function MachineEditorNotFound() {
  return (
    <EmptyState title="Machine not found" action={<Link to="/machines" className="btn btn-primary btn-md">Back to machines</Link>}>
      This machine does not exist.
    </EmptyState>
  );
}
