/**
 * Pi lab (/pi-lab, not linked from the menu): one Raspberry Pi 4B over MQTT.
 *  - Set the broker and the topics (each with a role); the backend subscribes (backend/src/routes/piLab.ts).
 *  - Everything shown comes from those messages: twin, charts, interfaces, USB devices, processes.
 *  - The readings are scored by the trained Raspberry Pi model (Isolation Forest + load-aware temperature residual).
 * On the Pi: `npm --prefix pi-agent run mqtt -- --url mqtt://<laptop-ip>:1883`. Lives on branch test/pi-lab.
 */
import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Area, AreaChart, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { PageHeader } from '../components/Shell';
import { Button } from '../components/ui';
import { buildParts, LEVEL_VAR, PI_TEMP_HOT, PI_TEMP_WARN, piTempLevel } from '../components/twin3d/parts';
import { useFleet } from '../hooks/useData';

const Twin3D = lazy(() => import('../components/twin3d/Twin3D'));

type Role = 'state' | 'cpu_temp' | 'cpu_load' | 'cpu_freq' | 'display';
const ROLE_TEXT: Record<Role, string> = {
  state: 'Pi state (JSON)',
  cpu_temp: 'CPU temperature',
  cpu_load: 'CPU load',
  cpu_freq: 'CPU clock',
  display: 'Display only',
};
interface TopicCfg { topic: string; role: Role }
interface Seen { topic: string; role: Role; payload: string; at: string; count: number }
interface Sample { ts: string; cpu_temp: number; cpu_load: number; cpu_freq: number; load_1m: number | null; load_5m: number | null }
interface Iface { name: string; driver: string | null; state: string; mac: string | null; ip: string | null; wireless: boolean; signal_dbm: number | null }
interface UsbDev { port: string; bus: number | null; vendor: string | null; product_id: string | null; manufacturer: string | null; product: string | null; speed_mbps: number | null; hub: boolean }
interface Proc { pid: number; user: string; cpu: number; mem: number; cmd: string }
interface PiState {
  host?: string;
  board?: string | null;
  /** Where the publisher took each field from (sent by the publisher itself). */
  sources?: Record<string, string>;
  cpu_temp?: number | null;
  cpu_load?: number | null;
  cpu_freq?: number | null;
  mem_used?: number | null;
  disk_used?: number | null;
  core_volts?: number | null;
  uptime?: number | null;
  under_voltage?: boolean;
  throttled?: boolean;
  freq_capped?: boolean;
  soft_temp_limit?: boolean;
  ifaces?: Iface[];
  usb?: UsbDev[];
  procs?: Proc[];
}
interface View {
  url: string;
  username: string;
  hasPassword: boolean;
  topics: TopicCfg[];
  lockedHost: string | null;
  ignoredHosts: string[];
  status: 'off' | 'connecting' | 'connected' | 'error';
  error: string | null;
  seen: Seen[];
  state: PiState | null;
  stateAt: string | null;
  samples: Sample[];
  baseline: { recording: boolean; since: string | null; rows: number; minRows: number; tempRange: [number, number] | null; loadRange: [number, number] | null };
  model: { name: string; version: string; rows: number; trainedAt: string } | null;
}
interface ScoreOut {
  status: string;
  model_version: string | null;
  results: { ts: string; health_pct: number; failure_risk: number; early_warning: boolean; anomaly_score: number; warmup?: boolean; deviation_sigma: Record<string, number> | null; contributions: Record<string, number> | null }[];
}

const STATUS_COLOR: Record<View['status'], string> = { off: 'var(--text-2)', connecting: 'var(--warning)', connected: 'var(--good)', error: 'var(--critical)' };
const hhmmss = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const ago = (iso: string | null) => {
  if (!iso) return '—';
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  return s < 60 ? `${s} s ago` : `${Math.round(s / 60)} min ago`;
};
const fmt = (v: number | null | undefined, d = 1, u = '') => (v == null || !Number.isFinite(v) ? '—' : `${v.toFixed(d)}${u ? ` ${u}` : ''}`);
const cell: React.CSSProperties = { padding: '4px 6px', textAlign: 'left', verticalAlign: 'top' };
const tbl: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 13 };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/pi-lab${path}`, { ...init, headers: { 'Content-Type': 'application/json' } });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  return body;
}

function Pill({ children, color }: { children: ReactNode; color?: string }) {
  return (
    <span style={{ background: 'var(--surface-3)', color, borderRadius: 6, padding: '2px 8px', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>{children}</span>
  );
}

function Section({ title, tag, children, actions }: { title: ReactNode; tag?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="card" style={{ display: 'grid', gap: 12, alignContent: 'start' }}>
      <div className="chart-head">
        <div className="chart-title" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {title} {tag}
        </div>
        {actions}
      </div>
      {children}
    </div>
  );
}

function Tile({ k, v, color }: { k: string; v: ReactNode; color?: string }) {
  return (
    <div className="card" style={{ padding: 10 }}>
      <div className="muted small">{k}</div>
      <div style={{ fontWeight: 700, fontSize: 18, color, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v}</div>
    </div>
  );
}

function Mini({ title, data, dataKey, unit, color, domain, refs = [], area = false, digits = 1 }: {
  title: string;
  data: object[];
  dataKey: string;
  unit: string;
  color: string;
  domain?: [number | string, number | string];
  refs?: { y: number; color: string }[];
  area?: boolean;
  digits?: number;
}) {
  const last = ([...data].reverse() as Record<string, unknown>[]).find((d) => typeof d[dataKey] === 'number')?.[dataKey] as number | undefined;
  const Chart = area ? AreaChart : LineChart;
  return (
    <div style={{ display: 'grid', gap: 4 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
        <span className="muted">{title}</span>
        <strong>{last != null ? `${last.toFixed(digits)} ${unit}` : '—'}</strong>
      </div>
      <div style={{ height: 120 }}>
        {data.length === 0 ? (
          <div className="muted small" style={{ display: 'grid', placeItems: 'center', height: '100%', border: '1px dashed var(--border)', borderRadius: 8 }}>No data yet</div>
        ) : (
          <ResponsiveContainer>
            <Chart data={data} margin={{ top: 4, right: 6, bottom: 0, left: -22 }}>
              <XAxis dataKey="label" tick={{ fontSize: 10 }} minTickGap={30} />
              <YAxis domain={domain ?? ['auto', 'auto']} tick={{ fontSize: 10 }} />
              <Tooltip formatter={(v: number) => `${Number(v).toFixed(digits)} ${unit}`} />
              {refs.map((r) => (
                <ReferenceLine key={r.y} y={r.y} stroke={r.color} strokeDasharray="4 4" />
              ))}
              {area ? (
                <Area type="monotone" dataKey={dataKey} stroke={color} fill={color} fillOpacity={0.15} isAnimationActive={false} strokeWidth={2} connectNulls />
              ) : (
                <Line type="monotone" dataKey={dataKey} stroke={color} dot={false} isAnimationActive={false} strokeWidth={2} connectNulls />
              )}
            </Chart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}

const FIELD_TEXT: Record<string, string> = {
  cpu_temp: 'temperature',
  cpu_load: 'load',
  cpu_freq: 'clock',
  mem_used: 'memory',
  disk_used: 'disk',
  core_volts: 'core voltage',
  flags: 'firmware flags',
  uptime: 'uptime',
  ifaces: 'interfaces',
  usb: 'USB',
  procs: 'processes',
};

/** "Source: MQTT <topic> · temperature: /sys/…" for the fields a section shows. */
/** Source names a publisher may send as a plain list, and the fields each one feeds. */
const SOURCE_FIELDS: Record<string, string[]> = {
  thermal_zone0: ['cpu_temp'],
  '/proc/stat': ['cpu_load'],
  cpufreq: ['cpu_freq'],
  loadavg: ['load_1m'],
  '/proc/meminfo': ['mem_used'],
  statfs: ['disk_used'],
  vcgencmd: ['core_volts', 'flags'],
  uptime: ['uptime'],
  '/sys/class/net': ['ifaces'],
  '/proc/net/wireless': ['ifaces'],
  '/sys/bus/usb/devices': ['usb'],
  ps: ['procs'],
  'device-tree': ['board'],
};

const str = (v: unknown): string | null => (v == null || v === '' ? null : String(v));
const numOrNull = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * Accept both publishers: pi-agent's mqttPublish.ts and the Pi's own Python script
 * (lowercase states, ip lists, bus_port/name/id for USB, sources as a list).
 */
function normalizeState(raw: Record<string, unknown>): PiState {
  const st = { ...raw } as PiState & Record<string, unknown>;
  if (Array.isArray(raw.ifaces)) {
    st.ifaces = (raw.ifaces as Record<string, unknown>[]).map((x) => {
      const ip = Array.isArray(x.ip) ? (x.ip as unknown[]).map(String).join(', ') : str(x.ip);
      const signal = numOrNull(x.signal_dbm ?? x.wifi_signal_dbm);
      const name = String(x.name ?? '?');
      return {
        name,
        driver: str(x.driver),
        state: String(x.state ?? 'unknown').toUpperCase(),
        mac: str(x.mac),
        ip: ip || null,
        wireless: typeof x.wireless === 'boolean' ? x.wireless : /^wlan/.test(name) || x.wifi_signal_dbm != null,
        signal_dbm: signal,
      };
    });
  }
  if (Array.isArray(raw.usb)) {
    st.usb = (raw.usb as Record<string, unknown>[]).map((u) => {
      const [vid, pid] = String(u.id ?? '').split(':');
      const name = str(u.product) ?? str(u.name);
      return {
        port: String(u.port ?? u.bus_port ?? '?'),
        bus: numOrNull(u.bus),
        vendor: str(u.vendor) ?? (vid || null),
        product_id: str(u.product_id) ?? (pid || null),
        manufacturer: str(u.manufacturer),
        product: name,
        speed_mbps: numOrNull(u.speed_mbps),
        hub: typeof u.hub === 'boolean' ? u.hub : /hub|host controller/i.test(name ?? '') || /^usb\d+$/.test(String(u.bus_port ?? '')),
      };
    });
  }
  if (Array.isArray(raw.sources)) {
    const map: Record<string, string> = {};
    for (const src of raw.sources as unknown[]) {
      for (const f of SOURCE_FIELDS[String(src)] ?? []) map[f] = map[f] ? `${map[f]}, ${String(src)}` : String(src);
    }
    st.sources = map;
  }
  return st;
}

function Src({ view, fields }: { view: View | null; fields: string[] }) {
  if (!view) return null;
  const stateTopic = view.seen.find((s) => s.role === 'state')?.topic ?? null;
  const parts = fields.map((f) => {
    const own = view.seen.find((s) => s.role === f); // a number topic for this field wins over the state JSON
    const topic = own?.topic ?? stateTopic;
    const from = own ? 'number topic' : (view.state ? normalizeState(view.state as unknown as Record<string, unknown>).sources?.[f] : null) ?? null;
    return { f, topic, from };
  });
  const topics = [...new Set(parts.map((p) => p.topic).filter(Boolean))];
  return (
    <div className="muted small" style={{ borderTop: '1px solid var(--border)', paddingTop: 6 }}>
      <strong>Source:</strong> {topics.length ? <>MQTT {topics.map((t, i) => <code key={t}>{i ? ', ' : ''}{t}</code>)}</> : 'no messages yet'}
      {parts.some((p) => p.from) && (
        <>
          {' '}·{' '}
          {parts
            .filter((p) => p.from)
            .map((p) => `${FIELD_TEXT[p.f] ?? p.f}: ${p.from}`)
            .join(' · ')}
        </>
      )}
    </div>
  );
}

/** Broker + topics. Saving (re)connects the backend's MQTT client. */
function ConnectionCard({ view, onSaved }: { view: View | null; onSaved: (v: View) => void }) {
  const [url, setUrl] = useState('mqtt://pi-lab-mqtt:1883');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [topics, setTopics] = useState<TopicCfg[]>([{ topic: 'pi/+/state', role: 'state' }]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // take the backend's current settings once
  useEffect(() => {
    if (!view || loaded) return;
    setLoaded(true);
    if (view.url) {
      setUrl(view.url);
      setUsername(view.username);
      if (view.topics.length) setTopics(view.topics);
    }
  }, [view, loaded]);

  const save = async (connect: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      const body: Record<string, unknown> = { url: connect ? url : '', username, topics: topics.filter((t) => t.topic.trim()) };
      if (password) body.password = password;
      onSaved(await call<View>('/mqtt', { method: 'PUT', body: JSON.stringify(body) }));
      setPassword('');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const upd = (i: number, patch: Partial<TopicCfg>) => setTopics((ts) => ts.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const status = view?.status ?? 'off';

  return (
    <Section
      title="MQTT connection"
      tag={<Pill color={STATUS_COLOR[status]}>● {status}{view?.url && status !== 'off' ? ` · ${view.url}` : ''}</Pill>}
      actions={
        <div style={{ display: 'flex', gap: 8 }}>
          <Button size="sm" variant="primary" disabled={busy || !url.trim()} onClick={() => void save(true)}>
            {status === 'off' ? 'Connect' : 'Save & reconnect'}
          </Button>
          {status !== 'off' && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void save(false)}>
              Disconnect
            </Button>
          )}
        </div>
      }
    >
      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: 10 }}>
        <label className="field">Broker URL<input type="text" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="mqtt://192.168.1.10:1883" /></label>
        <label className="field">Username<input type="text" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="optional" autoComplete="off" /></label>
        <label className="field">
          Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={view?.hasPassword ? '(kept)' : 'optional'} autoComplete="new-password" />
        </label>
      </div>
      <table style={tbl}>
        <thead>
          <tr><th style={cell}>Topic (+ and # allowed)</th><th style={cell}>Role</th><th style={cell} /></tr>
        </thead>
        <tbody>
          {topics.map((t, i) => (
            <tr key={i}>
              <td style={cell}><input type="text" aria-label="Topic" value={t.topic} onChange={(e) => upd(i, { topic: e.target.value })} placeholder="pi/raspberrypi/cpu_temp" style={{ width: '100%' }} /></td>
              <td style={cell}>
                <select aria-label="Role" value={t.role} onChange={(e) => upd(i, { role: e.target.value as Role })}>
                  {(Object.keys(ROLE_TEXT) as Role[]).map((r) => (
                    <option key={r} value={r}>{ROLE_TEXT[r]}</option>
                  ))}
                </select>
              </td>
              <td style={cell}><Button size="sm" variant="ghost" aria-label={`Remove ${t.topic}`} onClick={() => setTopics((ts) => ts.filter((_, j) => j !== i))}>✕</Button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <Button size="sm" onClick={() => setTopics((ts) => [...ts, { topic: '', role: 'display' }])}>Add topic</Button>
        <span className="muted small">Changes apply on “{status === 'off' ? 'Connect' : 'Save & reconnect'}”.</span>
      </div>
      {view?.lockedHost && (
        <div className="small">
          Following one Pi: <strong>{view.lockedHost}</strong>
          {view.ignoredHosts.length > 0 && <span style={{ color: 'var(--warning)' }}> · ignoring {view.ignoredHosts.join(', ')}</span>}
          <span className="muted"> (reconnect to follow a different Pi)</span>
        </div>
      )}
      {(err || view?.error) && <div className="small" style={{ color: 'var(--critical)' }}>{err ?? view?.error}</div>}
      {view && view.url && (status === 'connecting' || status === 'error') && (
        <div className="small" style={{ color: 'var(--warning)' }}>
          Cannot reach the broker at <code>{view.url}</code> yet. Is it running, and can this computer reach it (ping the host)? A broker on the Pi needs
          the Pi's address, e.g. <code>mqtt://192.168.29.201:1883</code>, and must listen on the network, not only on 127.0.0.1.
        </div>
      )}
      {status === 'connected' && view && view.seen.length === 0 && (
        <div className="small" style={{ color: 'var(--warning)' }}>
          Connected to <code>{view.url}</code>, but nothing has arrived on {view.topics.map((t) => t.topic).join(', ') || 'any topic'}. Check that the Pi publishes to this
          broker (not to another one) and that the topic names match, e.g. <code>pi/embedos/state</code>.
        </div>
      )}
      <div className="muted small">
        On the Pi: <code>npm --prefix pi-agent run mqtt -- --url mqtt://&lt;this-laptop-ip&gt;:1883</code> publishes <code>pi/&lt;hostname&gt;/state</code> (JSON) and{' '}
        <code>pi/&lt;hostname&gt;/cpu_temp</code>, <code>cpu_load</code>, <code>cpu_freq</code>, <code>mem_used</code>.
      </div>
    </Section>
  );
}

/** Model score of the MQTT samples (POST /api/pi-lab/score every 5 s). */
function ScorePanel({ samples, own }: { samples: Sample[]; own: View['model'] }) {
  const { machines } = useFleet();
  const pi = (machines ?? []).find((m) => m.profile === 'raspberry-pi-4b') ?? null;
  const [out, setOut] = useState<ScoreOut | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 5000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (samples.length < 5) return;
    let alive = true;
    call<ScoreOut>('/score', { method: 'POST', body: JSON.stringify({ machine: pi?.name, readings: samples.slice(-600) }) })
      .then((o) => {
        if (alive) {
          setOut(o);
          setErr(null);
        }
      })
      .catch((e: Error) => alive && setErr(e.message));
    return () => {
      alive = false;
    };
  }, [tick, pi?.name, own?.name]); // eslint-disable-line react-hooks/exhaustive-deps
  const modelName = own?.name ?? pi?.name ?? 'Raspberry Pi';

  const rows = (out?.results ?? []).filter((r) => !r.warmup);
  const data = rows.map((r) => ({ label: hhmmss(r.ts), health: r.health_pct, risk: r.failure_risk * 100, anomaly: r.anomaly_score, excess: r.deviation_sigma?.temp_excess ?? null }));
  const last = rows[rows.length - 1];
  const drivers = last?.contributions ? Object.entries(last.contributions).sort((a, b) => b[1] - a[1]).slice(0, 5) : [];

  return (
    <Section title="Model score" tag={<Pill color={own ? 'var(--good)' : 'var(--warning)'}>Isolation Forest · {modelName}{out?.model_version ? ` · ${out.model_version}` : ''}</Pill>}>
      {samples.length < 5 ? (
        <div className="muted small">Waiting for CPU temperature, load and clock over MQTT (a state topic, or one topic for each).</div>
      ) : err ? (
        <div className="small" style={{ color: 'var(--critical)' }}>Could not score: {err}</div>
      ) : out?.status === 'untrained' ? (
        <div className="muted small">No trained Raspberry Pi model yet: train the Pi machine (its Settings tab → Train model).</div>
      ) : !last ? (
        <div className="muted small">Collecting the first 30 seconds…</div>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 10 }}>
            <Tile k="Health" v={`${last.health_pct.toFixed(1)} %`} />
            <Tile k="Failure risk" v={`${(last.failure_risk * 100).toFixed(1)} %`} />
            <Tile k="Anomaly score" v={last.anomaly_score.toFixed(3)} />
            <Tile k="Early warning" v={last.early_warning ? 'yes' : 'no'} color={last.early_warning ? 'var(--critical)' : undefined} />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 16 }}>
            <Mini title="Health score" data={data} dataKey="health" unit="%" color="var(--series-1)" domain={[0, 100]} area />
            <Mini title="Failure risk" data={data} dataKey="risk" unit="%" color="var(--series-3)" domain={[0, 100]} area />
            <Mini title="Isolation Forest anomaly score" data={data} dataKey="anomaly" unit="" color="var(--series-7)" digits={3} />
            <Mini title="Temperature above expected (for its load)" data={data} dataKey="excess" unit="σ" color="var(--series-5)" refs={[{ y: 2, color: 'var(--warning)' }, { y: 4, color: 'var(--critical)' }]} />
          </div>
          {drivers.length > 0 && (
            <div style={{ display: 'grid', gap: 4 }}>
              <div className="muted small">What drives the score now</div>
              {drivers.map(([k, v]) => (
                <div key={k} style={{ display: 'grid', gridTemplateColumns: '160px 1fr 50px', gap: 8, alignItems: 'center', fontSize: 13 }}>
                  <span>{k}</span>
                  <span style={{ height: 6, background: 'var(--surface-3)', borderRadius: 3 }}>
                    <span style={{ display: 'block', height: 6, width: `${Math.max(1, v * 100)}%`, background: 'var(--series-2)', borderRadius: 3 }} />
                  </span>
                  <span>{(v * 100).toFixed(0)} %</span>
                </div>
              ))}
            </div>
          )}
          <div className="muted small">
            The last {Math.min(samples.length, 600)} MQTT samples, scored every 5 s by the {modelName} model.{' '}
            {own ? 'Trained on this Pi as it runs (no fan), so “normal” means this Pi.' : `${modelName} was trained on another Pi; train this Pi's own model below for a fair score.`}
          </div>
          <div className="muted small" style={{ borderTop: '1px solid var(--border)', paddingTop: 6 }}>
            <strong>Source:</strong> MQTT samples (1 per second) → backend <code>/api/pi-lab/score</code> → Python scorer <code>/score</code>, model <code>{modelName}</code>
          </div>
        </>
      )}
    </Section>
  );
}

/** Record this Pi's normal running over MQTT and train its own model (no fan = its normal). */
function OwnModelCard({ view, onSaved }: { view: View | null; onSaved: (v: View) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const b = view?.baseline;
  const own = view?.model ?? null;
  const act = async (path: string, body?: object) => {
    setBusy(true);
    setErr(null);
    try {
      onSaved(await call<View>(path, { method: 'POST', body: JSON.stringify(body ?? {}) }));
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const rows = b?.rows ?? 0;
  const goal = 1800; // 30 min
  const live = view?.status === 'connected' && (view?.samples.length ?? 0) > 0;
  return (
    <Section
      title="This Pi's model"
      tag={own ? <Pill color="var(--good)">{own.name} · {own.version}</Pill> : <Pill color="var(--warning)">not trained on this Pi yet</Pill>}
      actions={
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {b?.recording ? (
            <Button size="sm" disabled={busy} onClick={() => void act('/baseline', { action: 'stop' })}>Stop recording</Button>
          ) : (
            <Button size="sm" disabled={busy || !live} onClick={() => void act('/baseline', { action: 'start' })}>{rows ? 'Resume recording' : 'Start recording'}</Button>
          )}
          <Button size="sm" variant="ghost" disabled={busy || !rows} onClick={() => void act('/baseline', { action: 'clear' })}>Clear</Button>
          <Button size="sm" variant="primary" disabled={busy || rows < (b?.minRows ?? 300)} onClick={() => void act('/train')}>
            {busy ? 'Working…' : own ? 'Retrain on recording' : 'Train on this Pi'}
          </Button>
        </div>
      }
    >
      <div className="small">
        The model learns how hot <strong>this</strong> Pi runs at each load. Without a fan it runs hotter, so record it as you will use it (no fan, same case) while it goes
        through every load: on the Pi run <code>./baseline.sh</code> (stress-ng at 0/25/50/75/100 %, about 1 h; <code>MINUTES=3 ROUNDS=1 ./baseline.sh</code> for 15 min).
      </div>
      <div style={{ display: 'grid', gap: 4 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13 }}>
          <span>
            {b?.recording ? <span style={{ color: 'var(--critical)', fontWeight: 700 }}>● recording</span> : 'Recorded'} · {rows} samples ({Math.floor(rows / 60)} min)
          </span>
          <span className="muted">min {b?.minRows ?? 300} · aim for {goal / 60}+ min</span>
        </div>
        <span style={{ height: 8, background: 'var(--surface-3)', borderRadius: 4 }}>
          <span style={{ display: 'block', height: 8, width: `${Math.min(100, (rows / goal) * 100)}%`, background: rows >= (b?.minRows ?? 300) ? 'var(--good)' : 'var(--warning)', borderRadius: 4 }} />
        </span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
        <Tile k="Temperature range" v={b?.tempRange ? `${b.tempRange[0].toFixed(1)} – ${b.tempRange[1].toFixed(1)} °C` : '—'} />
        <Tile k="Load range" v={b?.loadRange ? `${b.loadRange[0].toFixed(0)} – ${b.loadRange[1].toFixed(0)} %` : '—'} color={b?.loadRange && b.loadRange[1] - b.loadRange[0] < 50 ? 'var(--warning)' : undefined} />
        <Tile k="Trained" v={own ? `${new Date(own.trainedAt).toLocaleString()}${own.rows ? ` · ${own.rows} samples` : ''}` : '—'} />
      </div>
      {b?.loadRange && b.loadRange[1] - b.loadRange[0] < 50 && <div className="small" style={{ color: 'var(--warning)' }}>The recording covers only a narrow load range; run baseline.sh so the model sees low and high load.</div>}
      {!live && !rows && <div className="muted small">Connect to the broker and wait for the Pi's readings first.</div>}
      {err && <div className="small" style={{ color: 'var(--critical)' }}>{err}</div>}
    </Section>
  );
}

export function PiLabPage() {
  const [view, setView] = useState<View | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [hasFan, setHasFan] = useState(false);
  const [spin, setSpin] = useState(true);
  const [resetKey, setResetKey] = useState(0);

  useEffect(() => {
    let alive = true;
    const pull = () =>
      call<View>('/mqtt')
        .then((v) => {
          if (alive) {
            setView(v);
            setErr(null);
          }
        })
        .catch((e: Error) => alive && setErr(e.message));
    void pull();
    const id = setInterval(() => void pull(), 1000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const samples = useMemo(() => view?.samples ?? [], [view]);
  const st = useMemo(() => (view?.state ? normalizeState(view.state as unknown as Record<string, unknown>) : null), [view?.state]);
  const lastS = samples[samples.length - 1] ?? null;
  const temp = lastS?.cpu_temp ?? st?.cpu_temp ?? null;
  const load = lastS?.cpu_load ?? st?.cpu_load ?? null;
  const freq = lastS?.cpu_freq ?? st?.cpu_freq ?? null;
  const series = useMemo(() => samples.slice(-300).map((s) => ({ label: hhmmss(s.ts), temp: s.cpu_temp, load: s.cpu_load, freq: s.cpu_freq })), [samples]);
  const temps = series.map((s) => s.temp);
  const lo = temps.length ? Math.min(...temps) : null;
  const hi = temps.length ? Math.max(...temps) : null;

  const values: Record<string, number | null> = {
    cpu_temp: temp,
    cpu_load: load,
    cpu_freq: freq,
    soft_temp_limit: st?.soft_temp_limit ? 1 : 0,
    throttled: st?.throttled ? 1 : 0,
  };
  const sensors = [
    { key: 'cpu_temp', label: 'CPU temperature', unit: '°C', digits: 1 },
    { key: 'cpu_load', label: 'CPU load', unit: '%', digits: 0 },
    { key: 'cpu_freq', label: 'CPU clock', unit: 'MHz', digits: 0 },
  ];
  const parts = useMemo(
    () =>
      buildParts({ twin: 'pi', sensors, values, health: null, scored: false, spec: null }).map((p) =>
        p.id === 'cooling' && !hasFan
          ? { ...p, name: 'Heatsink (no fan)', what: 'Passive heatsink only: the Pi runs hotter for the same load and leans on throttling above 80 °C.' }
          : p,
      ),
    [temp, load, freq, hasFan], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const level = piTempLevel(temp);
  const host = st?.host ?? null;
  const flags = st ? [st.under_voltage && 'under-voltage', st.throttled && 'throttled', st.freq_capped && 'clock capped', st.soft_temp_limit && 'soft temp limit'].filter(Boolean) : [];

  return (
    <>
      <PageHeader title={`Pi lab${host ? ` · ${host}` : ''}`} subtitle={`${st?.board ?? 'Raspberry Pi 4B'} over MQTT, scored by the Isolation Forest model`} />
      {err && <div className="card small" style={{ color: 'var(--critical)', marginBottom: 16 }}>Backend: {err}</div>}
      {st && !st.board?.startsWith('Raspberry Pi 4') && (
        <div className="card small" style={{ color: 'var(--warning)', marginBottom: 16 }}>
          The publisher reports board “{st.board ?? 'unknown'}”, not a Raspberry Pi 4. This page and its model are for a Raspberry Pi 4B.
        </div>
      )}

      <ConnectionCard view={view} onSaved={setView} />

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.3fr) minmax(0, 1fr)', gap: 16, alignItems: 'start', marginTop: 16 }}>
        <div className="card">
          <div className="chart-head">
            <div className="chart-title" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              Digital twin {view?.stateAt && <Pill>last message {ago(view.stateAt)}</Pill>}
            </div>
            <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
              <div className="tool-group" role="group" aria-label="3D view">
                <button className={`tool ${spin ? 'is-on' : ''}`} aria-pressed={spin} onClick={() => setSpin((x) => !x)} title="Turn the model slowly">
                  Auto-rotate
                </button>
                <button className="tool" onClick={() => setResetKey((k) => k + 1)} title="Back to the starting view">
                  Reset view
                </button>
              </div>
              <label className="small" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="checkbox" checked={hasFan} onChange={(e) => setHasFan(e.target.checked)} /> fan fitted
              </label>
              <span style={{ fontWeight: 700, color: LEVEL_VAR[level] }}>
                {fmt(temp, 1, '°C')} · {fmt(freq, 0, 'MHz')}
              </span>
            </div>
          </div>
          <div className="twin3d-stage" style={{ marginTop: 10 }}>
            <Suspense fallback={<div className="twin3d-loading">Loading 3D model…</div>}>
              <Twin3D twin="pi" parts={parts} values={values} knobs={{ fanOk: hasFan, noFan: !hasFan }} autoRotate={spin} resetKey={resetKey} />
            </Suspense>
          </div>
          <div style={{ marginTop: 10 }}>
            <Src view={view} fields={['cpu_temp', 'cpu_load', 'cpu_freq']} />
          </div>
        </div>

        <Section title="CPU">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
            <Tile k="Temperature" v={fmt(temp, 1, '°C')} color={LEVEL_VAR[level]} />
            <Tile k="Min / max" v={lo != null && hi != null ? `${lo.toFixed(1)} / ${hi.toFixed(1)}` : '—'} />
            <Tile k="Swing" v={lo != null && hi != null ? `${(hi - lo).toFixed(1)} °C` : '—'} />
          </div>
          <Mini title="CPU temperature" data={series} dataKey="temp" unit="°C" color="var(--series-1)" refs={[{ y: PI_TEMP_WARN, color: 'var(--warning)' }, { y: PI_TEMP_HOT, color: 'var(--critical)' }]} />
          <Mini title="CPU load" data={series} dataKey="load" unit="%" color="var(--series-4)" domain={[0, 100]} digits={0} area />
          <Mini title="CPU clock" data={series} dataKey="freq" unit="MHz" color="var(--series-6)" domain={[0, 2000]} digits={0} />
          <div className="muted small">Last {series.length} s · amber ≥ {PI_TEMP_WARN} °C, red ≥ {PI_TEMP_HOT} °C, the firmware caps the clock at 80 °C</div>
          <Src view={view} fields={['cpu_temp', 'cpu_load', 'cpu_freq']} />
        </Section>
      </div>

      <div style={{ marginTop: 16 }}>
        <ScorePanel samples={samples} own={view?.model ?? null} />
      </div>

      <div style={{ marginTop: 16 }}>
        <OwnModelCard view={view} onSaved={setView} />
      </div>

      {st && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr))', gap: 10, marginTop: 16 }}>
          <Tile k="Memory used" v={fmt(st.mem_used, 1, '%')} />
          <Tile k="Disk used" v={fmt(st.disk_used, 1, '%')} />
          <Tile k="Core voltage" v={fmt(st.core_volts, 3, 'V')} />
          <Tile k="Uptime" v={st.uptime != null ? `${Math.floor(st.uptime / 3600)} h ${Math.floor((st.uptime % 3600) / 60)} min` : '—'} />
          <Tile k="Firmware flags" v={flags.length ? flags.join(', ') : 'none'} color={flags.length ? 'var(--critical)' : 'var(--good)'} />
          <div style={{ gridColumn: '1 / -1' }}>
            <Src view={view} fields={['mem_used', 'disk_used', 'core_volts', 'flags', 'uptime']} />
          </div>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 16, marginTop: 16 }}>
        <Section title="Network interfaces" tag={st?.ifaces ? <Pill>{st.ifaces.filter((i) => i.state === 'UP').length} of {st.ifaces.length} up</Pill> : undefined}>
          {!st?.ifaces?.length ? (
            <div className="muted small">Comes with the Pi state topic.</div>
          ) : (
            <table style={tbl}>
              <thead><tr><th style={cell}>Name</th><th style={cell}>Driver</th><th style={cell}>State</th><th style={cell}>IP</th><th style={cell}>Signal</th></tr></thead>
              <tbody>
                {st.ifaces.map((x) => (
                  <tr key={x.name}>
                    <td style={cell}><strong>{x.name}</strong>{x.wireless && <span className="muted"> · Wi-Fi</span>}</td>
                    <td style={cell}>{x.driver ?? '—'}</td>
                    <td style={{ ...cell, color: x.state === 'UP' ? 'var(--good)' : 'var(--text-2)', fontWeight: 600 }}>{x.state}</td>
                    <td style={cell}>{x.ip ?? '—'}</td>
                    <td style={cell}>{x.signal_dbm == null ? '—' : x.signal_dbm < 0 ? `${x.signal_dbm} dBm` : `${x.signal_dbm} (link quality)`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <Src view={view} fields={['ifaces']} />
        </Section>

        <Section title="USB devices" tag={st?.usb ? <Pill>{st.usb.filter((u) => !u.hub).length} connected</Pill> : undefined}>
          {!st?.usb ? (
            <div className="muted small">Comes with the Pi state topic.</div>
          ) : st.usb.length === 0 ? (
            <div className="muted small">No USB devices plugged in.</div>
          ) : (
            <table style={tbl}>
              <thead><tr><th style={cell}>Bus-port</th><th style={cell}>Device</th><th style={cell}>ID</th><th style={cell}>Speed</th></tr></thead>
              <tbody>
                {st.usb.map((u) => (
                  <tr key={u.port} style={u.hub ? { color: 'var(--text-2)' } : undefined}>
                    <td style={cell}><code>{u.port}</code></td>
                    <td style={cell}>{[u.manufacturer, u.product].filter(Boolean).join(' ') || '—'}{u.hub ? ' (hub)' : ''}</td>
                    <td style={cell}><code>{u.vendor ?? '????'}:{u.product_id ?? '????'}</code></td>
                    <td style={cell}>{u.speed_mbps != null ? `${u.speed_mbps >= 5000 ? 'USB 3' : u.speed_mbps >= 480 ? 'USB 2' : 'USB 1'} · ${u.speed_mbps} Mb/s` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <Src view={view} fields={['usb']} />
        </Section>
      </div>

      <div style={{ marginTop: 16 }}>
        <Section title="Running processes" tag={st?.procs?.length ? <Pill>top {st.procs.length} by CPU</Pill> : undefined}>
          {!st?.procs?.length ? (
            <div className="muted small">Comes with the Pi state topic.</div>
          ) : (
            <table style={tbl}>
              <thead><tr><th style={cell}>PID</th><th style={cell}>User</th><th style={cell}>Command</th><th style={cell}>%CPU</th><th style={cell}>%MEM</th></tr></thead>
              <tbody>
                {st.procs.map((p) => (
                  <tr key={p.pid}>
                    <td style={cell}>{p.pid}</td>
                    <td style={cell}>{p.user}</td>
                    <td style={cell}><code>{p.cmd}</code></td>
                    <td style={cell}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ display: 'inline-block', width: 60, height: 6, background: 'var(--surface-3)', borderRadius: 3 }}>
                          <span style={{ display: 'block', width: `${Math.min(100, p.cpu)}%`, height: 6, background: 'var(--series-1)', borderRadius: 3 }} />
                        </span>
                        {p.cpu.toFixed(1)}
                      </span>
                    </td>
                    <td style={cell}>{p.mem.toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <Src view={view} fields={['procs']} />
        </Section>
      </div>

      <div style={{ marginTop: 16 }}>
        <Section title="Topics" tag={view?.seen.length ? <Pill>{view.seen.length} receiving</Pill> : undefined}>
          {!view?.seen.length ? (
            <div className="muted small">No messages yet on the subscribed topics.</div>
          ) : (
            <table style={tbl}>
              <thead><tr><th style={cell}>Topic</th><th style={cell}>Role</th><th style={cell}>Last message</th><th style={cell}>When</th><th style={cell}>Count</th></tr></thead>
              <tbody>
                {view.seen.map((s) => (
                  <tr key={`${s.role}|${s.topic}`}>
                    <td style={cell}><code>{s.topic}</code></td>
                    <td style={cell}>{ROLE_TEXT[s.role]}</td>
                    <td style={{ ...cell, maxWidth: 480 }}><code style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.payload}</code></td>
                    <td style={cell}>{ago(s.at)}</td>
                    <td style={cell}>{s.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>
      </div>
    </>
  );
}
