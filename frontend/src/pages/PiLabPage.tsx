/**
 * Pi lab (/pi-lab, not linked from the menu): a page for one Raspberry Pi 4B.
 *  - Hand-entered values (temperature, interfaces, USB ports, processes), labelled "Test input";
 *    the entry fields fold away behind an "Edit values" dropdown. Kept in localStorage only.
 *  - The real Python model's live output for the fleet's Raspberry Pi machine (health, risk, readings),
 *    read from the backend and labelled with what the machine is (simulated Pi or device).
 * Lives on branch test/pi-lab.
 */
import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Area, AreaChart, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '../api';
import { PageHeader } from '../components/Shell';
import { Button } from '../components/ui';
import { buildParts, LEVEL_VAR, PI_TEMP_HOT, PI_TEMP_WARN, piTempLevel } from '../components/twin3d/parts';
import { useFleet } from '../hooks/useData';
import type { HealthResult, LiveReading } from '../types';

const Twin3D = lazy(() => import('../components/twin3d/Twin3D'));

interface Iface { name: string; driver: string; state: 'UP' | 'DOWN'; ip: string }
interface UsbPort { port: string; device: string }
interface Proc { pid: number; user: string; cmd: string; cpu: number; mem: number }
interface Lab {
  host: string;
  baseTemp: number;
  swing: number; // ± °C
  periodS: number;
  cpuLoad: number;
  hasFan: boolean;
  ifaces: Iface[];
  usb: UsbPort[];
  procs: Proc[];
}

const KEY = 'pi-lab.v1';
/** Assumption: the Pi's temperature stays within ±2 °C of its base value. */
const MAX_SWING = 2;
const PORTS = ['USB 3.0 (blue) top', 'USB 3.0 (blue) bottom', 'USB 2.0 (black) top', 'USB 2.0 (black) bottom'];

const DEFAULT: Lab = {
  host: 'raspberrypi',
  baseTemp: 62,
  swing: 2,
  periodS: 30,
  cpuLoad: 40,
  hasFan: false,
  ifaces: [
    { name: 'eth0', driver: 'bcmgenet', state: 'DOWN', ip: '' },
    { name: 'wlan0', driver: 'brcmfmac', state: 'UP', ip: '192.168.1.42' },
    { name: 'wlan1', driver: 'rtl8192cu', state: 'UP', ip: '' },
    { name: 'wlan2', driver: 'mt7601u', state: 'DOWN', ip: '' },
  ],
  usb: PORTS.map((port) => ({ port, device: '' })),
  procs: [
    { pid: 1, user: 'root', cmd: '/sbin/init', cpu: 0.1, mem: 0.3 },
    { pid: 612, user: 'root', cmd: '/usr/sbin/sshd -D', cpu: 0.0, mem: 0.2 },
    { pid: 1204, user: 'pi', cmd: 'python3 monitor.py', cpu: 12.5, mem: 1.8 },
  ],
};

function load(): Lab {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULT;
    const l = { ...DEFAULT, ...(JSON.parse(raw) as Partial<Lab>) };
    return { ...l, swing: Math.min(MAX_SWING, Math.max(0, l.swing)) };
  } catch {
    return DEFAULT;
  }
}

const num = (s: string, d = 0) => (Number.isFinite(Number(s)) && s.trim() !== '' ? Number(s) : d);
const clockFor = (temp: number, load: number) => (temp >= 85 ? 600 : temp >= 80 ? 1000 : load > 15 ? 1500 : 600);

function Tag({ children = 'Test input' }: { children?: ReactNode }) {
  return (
    <span style={{ background: 'var(--surface-3)', borderRadius: 6, padding: '2px 8px', fontSize: 12, fontWeight: 600 }}>{children}</span>
  );
}

function Section({ title, tag, children, actions }: { title: ReactNode; tag?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="card" style={{ display: 'grid', gap: 12, alignContent: 'start' }}>
      <div className="chart-head">
        <div className="chart-title" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {title} {tag ?? <Tag />}
        </div>
        {actions}
      </div>
      {children}
    </div>
  );
}

/** Entry fields, folded away until opened. */
function Edit({ children, label = 'Edit values' }: { children: ReactNode; label?: string }) {
  return (
    <details style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
      <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 13 }}>{label}</summary>
      <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>{children}</div>
    </details>
  );
}

function Mini({
  title,
  data,
  dataKey,
  unit,
  color,
  domain,
  refs = [],
  area = false,
  digits = 1,
}: {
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
      </div>
    </div>
  );
}

const cell: React.CSSProperties = { padding: '4px 6px', textAlign: 'left' };
const tbl: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 13 };
const hhmmss = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

interface Sample { ts: string; label: string; temp: number; freq: number; load: number }
interface ScoreOut {
  status: string;
  model_version: string | null;
  results: { ts: string; health_pct: number; failure_risk: number; early_warning: boolean; warmup?: boolean; deviation_sigma: Record<string, number> | null; contributions: Record<string, number> | null }[];
}

/** The real Python model scoring the hand-entered series (POST /api/pi-lab/score every 5 s). */
function InputScorePanel({ series }: { series: Sample[] }) {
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
    if (series.length < 5) return;
    let alive = true;
    void (async () => {
      try {
        const res = await fetch('/api/pi-lab/score', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ machine: pi?.name, readings: series.map((p) => ({ ts: p.ts, cpu_temp: p.temp, cpu_load: p.load, cpu_freq: p.freq })) }),
        });
        const body = (await res.json().catch(() => ({}))) as ScoreOut & { error?: string };
        if (!alive) return;
        if (!res.ok) throw new Error(body.error ?? `${res.status}`);
        setOut(body);
        setErr(null);
      } catch (e) {
        if (alive) setErr((e as Error).message);
      }
    })();
    return () => {
      alive = false;
    };
  }, [tick, pi?.name]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = (out?.results ?? []).filter((r) => !r.warmup);
  const data = rows.map((r) => ({
    label: hhmmss(r.ts),
    health: r.health_pct,
    risk: r.failure_risk * 100,
    excess: r.deviation_sigma?.temp_excess ?? null,
  }));
  const last = rows[rows.length - 1];
  const drivers = last?.contributions ? Object.entries(last.contributions).sort((a, b) => b[1] - a[1]).slice(0, 5) : [];

  return (
    <Section title="Python model · score of the test input" tag={<Tag>Test input → model</Tag>}>
      {err ? (
        <div className="muted small">Could not score: {err}</div>
      ) : out?.status === 'untrained' ? (
        <div className="muted small">No trained Raspberry Pi model yet. Train the Pi machine (Settings → Train model), then this scores the values above.</div>
      ) : !last ? (
        <div className="muted small">Collecting the first 30 seconds of input…</div>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 10 }}>
            {[
              ['Health', `${last.health_pct.toFixed(1)} %`],
              ['Failure risk', `${(last.failure_risk * 100).toFixed(1)} %`],
              ['Early warning', last.early_warning ? 'yes' : 'no'],
              ['Model', `${pi?.name ?? 'profile'} · ${out?.model_version ?? '—'}`],
            ].map(([k, v]) => (
              <div key={k} className="card" style={{ padding: 10 }}>
                <div className="muted small">{k}</div>
                <div style={{ fontWeight: 700, fontSize: 18, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{v}</div>
              </div>
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 16 }}>
            <Mini title="Health score" data={data} dataKey="health" unit="%" color="var(--series-1)" domain={[0, 100]} area />
            <Mini title="Failure risk" data={data} dataKey="risk" unit="%" color="var(--series-3)" domain={[0, 100]} area />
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
          <div className="muted small">The values entered above, scored by the trained Raspberry Pi model every 5 s. Nothing is stored.</div>
        </>
      )}
    </Section>
  );
}

/** The real model's output for the fleet's Raspberry Pi (polls the backend every 5 s). */
function ModelPanel() {
  const { machines } = useFleet();
  const pi = (machines ?? []).find((m) => m.profile === 'raspberry-pi-4b') ?? null;
  const [readings, setReadings] = useState<LiveReading[]>([]);
  const [health, setHealth] = useState<HealthResult[]>([]);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!pi) return;
    let alive = true;
    const pull = async () => {
      const from = new Date(Date.now() - 15 * 60_000);
      try {
        const [r, h] = await Promise.all([api.readings(pi.id, from, 300), api.health(pi.id, from, 900)]);
        if (alive) {
          setReadings(r);
          setHealth(h);
          setErr(null);
        }
      } catch (e) {
        if (alive) setErr((e as Error).message);
      }
    };
    void pull();
    const id = setInterval(() => void pull(), 5000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [pi?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const hData = useMemo(
    () => [...health].sort((a, b) => a.ts.localeCompare(b.ts)).map((h) => ({ label: hhmmss(h.ts), health: h.healthPct, risk: h.failureRisk != null ? h.failureRisk * 100 : null, excess: h.deviationSigma?.temp_excess ?? null })),
    [health],
  );
  const rData = useMemo(
    () => [...readings].sort((a, b) => a.ts.localeCompare(b.ts)).map((r) => ({ label: hhmmss(r.ts), temp: r.values.cpu_temp ?? null, load: r.values.cpu_load ?? null, freq: r.values.cpu_freq ?? null })),
    [readings],
  );
  const latest = pi?.latestHealth ?? null;

  const tag = pi ? <Tag>{pi.simulated ? 'Simulated Pi' : 'Device'} · {pi.name}</Tag> : <Tag>No Pi in fleet</Tag>;
  return (
    <Section title="Python model · live score" tag={tag}>
      {!pi ? (
        <div className="muted small">No Raspberry Pi 4B machine in the fleet. Add one under Manage machines (or start the simulated Pi).</div>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 10 }}>
            {[
              ['Health', latest?.healthPct != null ? `${latest.healthPct.toFixed(1)} %` : '—'],
              ['Failure risk', latest?.failureRisk != null ? `${(latest.failureRisk * 100).toFixed(1)} %` : '—'],
              ['Early warning', latest?.earlyWarning == null ? '—' : latest.earlyWarning ? 'yes' : 'no'],
              ['Model', latest?.modelVersion ?? (pi.available ? 'learning' : 'offline')],
            ].map(([k, v]) => (
              <div key={k} className="card" style={{ padding: 10 }}>
                <div className="muted small">{k}</div>
                <div style={{ fontWeight: 700, fontSize: 18 }}>{v}</div>
              </div>
            ))}
          </div>
          {err && <div className="muted small">Could not load model data: {err}</div>}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 16 }}>
            <Mini title="Health score" data={hData} dataKey="health" unit="%" color="var(--series-1)" domain={[0, 100]} area />
            <Mini title="Failure risk" data={hData} dataKey="risk" unit="%" color="var(--series-3)" domain={[0, 100]} area />
            <Mini title="Temperature above expected (for its load)" data={hData} dataKey="excess" unit="σ" color="var(--series-5)" refs={[{ y: 2, color: 'var(--warning)' }, { y: 4, color: 'var(--critical)' }]} />
            <Mini title="CPU temperature" data={rData} dataKey="temp" unit="°C" color="var(--series-2)" refs={[{ y: PI_TEMP_WARN, color: 'var(--warning)' }, { y: PI_TEMP_HOT, color: 'var(--critical)' }]} />
            <Mini title="CPU load" data={rData} dataKey="load" unit="%" color="var(--series-4)" domain={[0, 100]} digits={0} area />
            <Mini title="CPU clock" data={rData} dataKey="freq" unit="MHz" color="var(--series-6)" domain={[0, 1600]} digits={0} />
          </div>
          <div className="muted small">Last 15 minutes from the backend, refreshed every 5 s.</div>
        </>
      )}
    </Section>
  );
}

export function PiLabPage() {
  const [lab, setLab] = useState<Lab>(load);
  const [series, setSeries] = useState<Sample[]>([]);
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => localStorage.setItem(KEY, JSON.stringify(lab)), [lab]);

  // Temperature = entered base ± entered swing (sine over the entered period, plus a little jitter).
  useEffect(() => {
    const t0 = Date.now();
    const id = setInterval(() => {
      const t = (Date.now() - t0) / 1000;
      const raw = lab.baseTemp + lab.swing * Math.sin((2 * Math.PI * t) / Math.max(2, lab.periodS)) + (Math.random() - 0.5) * 0.3;
      // never more than ±2 °C from the base, jitter included
      const temp = Math.round(Math.min(lab.baseTemp + MAX_SWING, Math.max(lab.baseTemp - MAX_SWING, raw)) * 10) / 10;
      setNow(temp);
      setSeries((s) => [...s.slice(-179), { ts: new Date().toISOString(), label: `${Math.round(t)}s`, temp, freq: clockFor(temp, lab.cpuLoad), load: lab.cpuLoad }]);
    }, 1000);
    return () => clearInterval(id);
  }, [lab.baseTemp, lab.swing, lab.periodS, lab.cpuLoad]);

  const set = <K extends keyof Lab>(k: K, v: Lab[K]) => setLab((l) => ({ ...l, [k]: v }));
  const temp = now ?? lab.baseTemp;
  const freq = clockFor(temp, lab.cpuLoad);
  const values: Record<string, number | null> = { cpu_temp: temp, cpu_load: lab.cpuLoad, cpu_freq: freq, soft_temp_limit: temp >= 80 ? 1 : 0, throttled: temp >= 85 ? 1 : 0 };
  const sensors = [
    { key: 'cpu_temp', label: 'CPU temperature', unit: '°C', digits: 1 },
    { key: 'cpu_load', label: 'CPU load', unit: '%', digits: 0 },
    { key: 'cpu_freq', label: 'CPU clock', unit: 'MHz', digits: 0 },
  ];
  const parts = useMemo(() => buildParts({ twin: 'pi', sensors, values, health: null, scored: false, spec: null }), [temp, lab.cpuLoad]); // eslint-disable-line react-hooks/exhaustive-deps
  const lo = series.length ? Math.min(...series.map((p) => p.temp)) : null;
  const hi = series.length ? Math.max(...series.map((p) => p.temp)) : null;
  const level = piTempLevel(temp);
  const usedPorts = lab.usb.filter((u) => u.device.trim()).length;
  const procCpu = lab.procs.reduce((a, p) => a + p.cpu, 0);

  const updIface = (i: number, patch: Partial<Iface>) => set('ifaces', lab.ifaces.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const updProc = (i: number, patch: Partial<Proc>) => set('procs', lab.procs.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  return (
    <>
      <PageHeader
        title={`Pi lab · ${lab.host}`}
        subtitle="Raspberry Pi 4B: hand-entered test input and the Python model's live score"
        actions={
          <Button size="sm" variant="ghost" onClick={() => { setLab(DEFAULT); setSeries([]); }}>
            Reset
          </Button>
        }
      />

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.3fr) minmax(0, 1fr)', gap: 16, alignItems: 'start' }}>
        <div className="card">
          <div className="chart-head">
            <div className="chart-title" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>Digital twin <Tag /></div>
            <span style={{ fontWeight: 700, color: LEVEL_VAR[level] }}>
              {temp.toFixed(1)} °C · {freq} MHz{temp >= 80 ? ' · clock capped' : ''}
            </span>
          </div>
          <div className="twin3d-stage" style={{ marginTop: 10 }}>
            <Suspense fallback={<div className="twin3d-loading">Loading 3D model…</div>}>
              <Twin3D twin="pi" parts={parts} values={values} knobs={{ fanOk: lab.hasFan, noFan: !lab.hasFan }} />
            </Suspense>
          </div>
        </div>

        <Section title="Temperature">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
            {[
              ['Now', `${temp.toFixed(1)} °C`],
              ['Min / max', lo != null && hi != null ? `${lo.toFixed(1)} / ${hi.toFixed(1)}` : '—'],
              ['Swing', lo != null && hi != null ? `${(hi - lo).toFixed(1)} °C` : '—'],
            ].map(([k, v]) => (
              <div key={k} className="card" style={{ padding: 10 }}>
                <div className="muted small">{k}</div>
                <div style={{ fontWeight: 700, fontSize: 18 }}>{v}</div>
              </div>
            ))}
          </div>
          <Mini title="CPU temperature" data={series} dataKey="temp" unit="°C" color="var(--series-1)" domain={[lab.baseTemp - 3, lab.baseTemp + 3]} refs={[{ y: PI_TEMP_WARN, color: 'var(--warning)' }, { y: PI_TEMP_HOT, color: 'var(--critical)' }]} />
          <Mini title="CPU clock (from temperature and load)" data={series} dataKey="freq" unit="MHz" color="var(--series-6)" domain={[0, 1600]} digits={0} />
          <div className="muted small">Assumed stable: within ±{MAX_SWING} °C of {lab.baseTemp} °C · Cooling: {lab.hasFan ? 'heatsink + fan' : 'heatsink only, no fan'} · amber ≥ {PI_TEMP_WARN} °C, red ≥ {PI_TEMP_HOT} °C, clock capped ≥ 80 °C</div>
          <Edit>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
              <label className="field">Base temperature (°C)<input type="number" value={lab.baseTemp} onChange={(e) => set('baseTemp', num(e.target.value, lab.baseTemp))} /></label>
              <label className="field">Fluctuation ± (°C, at most {MAX_SWING})<input type="number" min={0} max={MAX_SWING} step={0.1} value={lab.swing} onChange={(e) => set('swing', Math.min(MAX_SWING, Math.max(0, num(e.target.value, lab.swing))))} /></label>
              <label className="field">Period (s)<input type="number" min={2} value={lab.periodS} onChange={(e) => set('periodS', Math.max(2, num(e.target.value, lab.periodS)))} /></label>
              <label className="field">CPU load (%)<input type="number" min={0} max={100} value={lab.cpuLoad} onChange={(e) => set('cpuLoad', Math.min(100, Math.max(0, num(e.target.value, lab.cpuLoad))))} /></label>
              <label className="field">Hostname<input type="text" value={lab.host} onChange={(e) => set('host', e.target.value)} /></label>
              <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 22 }}>
                <input type="checkbox" checked={lab.hasFan} onChange={(e) => set('hasFan', e.target.checked)} /> Fan fitted
              </label>
            </div>
          </Edit>
        </Section>
      </div>

      <div style={{ marginTop: 16 }}>
        <InputScorePanel series={series} />
      </div>

      <div style={{ marginTop: 16 }}>
        <ModelPanel />
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 16, marginTop: 16 }}>
        <Section title="Network interfaces">
          <table style={tbl}>
            <thead><tr><th style={cell}>Name</th><th style={cell}>Driver</th><th style={cell}>State</th><th style={cell}>IP</th></tr></thead>
            <tbody>
              {lab.ifaces.map((x, i) => (
                <tr key={i}>
                  <td style={cell}><strong>{x.name}</strong></td>
                  <td style={cell}>{x.driver || '—'}</td>
                  <td style={{ ...cell, color: x.state === 'UP' ? 'var(--good)' : 'var(--text-2)', fontWeight: 600 }}>{x.state}</td>
                  <td style={cell}>{x.ip || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="muted small">{lab.ifaces.filter((x) => x.state === 'UP').length} of {lab.ifaces.length} interfaces up</div>
          <Edit>
            <table style={tbl}>
              <tbody>
                {lab.ifaces.map((x, i) => (
                  <tr key={i}>
                    <td style={cell}><input type="text" aria-label="Name" value={x.name} onChange={(e) => updIface(i, { name: e.target.value })} style={{ width: 80 }} /></td>
                    <td style={cell}><input type="text" aria-label="Driver" value={x.driver} onChange={(e) => updIface(i, { driver: e.target.value })} style={{ width: 100 }} /></td>
                    <td style={cell}>
                      <select aria-label="State" value={x.state} onChange={(e) => updIface(i, { state: e.target.value as Iface['state'] })}>
                        <option>UP</option><option>DOWN</option>
                      </select>
                    </td>
                    <td style={cell}><input type="text" aria-label="IP" value={x.ip} placeholder="IP" onChange={(e) => updIface(i, { ip: e.target.value })} style={{ width: 120 }} /></td>
                    <td style={cell}><Button size="sm" variant="ghost" aria-label={`Remove ${x.name}`} onClick={() => set('ifaces', lab.ifaces.filter((_, j) => j !== i))}>✕</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div><Button size="sm" onClick={() => set('ifaces', [...lab.ifaces, { name: `wlan${lab.ifaces.filter((x) => x.name.startsWith('wlan')).length}`, driver: '', state: 'DOWN', ip: '' }])}>Add interface</Button></div>
          </Edit>
        </Section>

        <Section title="USB ports">
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
            {lab.usb.map((u) => {
              const used = !!u.device.trim();
              return (
                <div key={u.port} className="card" style={{ padding: 10, borderLeft: `4px solid ${used ? 'var(--good)' : 'var(--border-strong)'}` }}>
                  <div className="muted small">{u.port}</div>
                  <div style={{ fontWeight: 700 }}>{used ? u.device : 'free'}</div>
                </div>
              );
            })}
          </div>
          <div className="muted small">{usedPorts} of 4 ports occupied</div>
          <Edit>
            {lab.usb.map((u, i) => (
              <label key={u.port} className="field">
                {u.port}
                <input type="text" value={u.device} placeholder="device name (empty = free)" onChange={(e) => set('usb', lab.usb.map((p, j) => (j === i ? { ...p, device: e.target.value } : p)))} />
              </label>
            ))}
          </Edit>
        </Section>
      </div>

      <div style={{ marginTop: 16 }}>
        <Section title="Running processes">
          <table style={tbl}>
            <thead><tr><th style={cell}>PID</th><th style={cell}>User</th><th style={cell}>Command</th><th style={cell}>%CPU</th><th style={cell}>%MEM</th></tr></thead>
            <tbody>
              {[...lab.procs].sort((a, b) => b.cpu - a.cpu).map((p, i) => (
                <tr key={i}>
                  <td style={cell}>{p.pid}</td>
                  <td style={cell}>{p.user}</td>
                  <td style={cell}><code>{p.cmd || '—'}</code></td>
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
          <div className="muted small">{lab.procs.length} processes · {procCpu.toFixed(1)} % CPU in total</div>
          <Edit>
            <table style={tbl}>
              <tbody>
                {lab.procs.map((p, i) => (
                  <tr key={i}>
                    <td style={cell}><input type="number" aria-label="PID" value={p.pid} onChange={(e) => updProc(i, { pid: num(e.target.value, p.pid) })} style={{ width: 80 }} /></td>
                    <td style={cell}><input type="text" aria-label="User" value={p.user} onChange={(e) => updProc(i, { user: e.target.value })} style={{ width: 70 }} /></td>
                    <td style={cell}><input type="text" aria-label="Command" value={p.cmd} placeholder="command" onChange={(e) => updProc(i, { cmd: e.target.value })} style={{ width: '100%' }} /></td>
                    <td style={cell}><input type="number" aria-label="%CPU" value={p.cpu} onChange={(e) => updProc(i, { cpu: num(e.target.value, p.cpu) })} style={{ width: 70 }} /></td>
                    <td style={cell}><input type="number" aria-label="%MEM" value={p.mem} onChange={(e) => updProc(i, { mem: num(e.target.value, p.mem) })} style={{ width: 70 }} /></td>
                    <td style={cell}><Button size="sm" variant="ghost" aria-label={`Remove ${p.cmd || p.pid}`} onClick={() => set('procs', lab.procs.filter((_, j) => j !== i))}>✕</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div><Button size="sm" onClick={() => set('procs', [...lab.procs, { pid: 1000 + Math.floor(Math.random() * 30000), user: 'pi', cmd: '', cpu: 0, mem: 0 }])}>Add process</Button></div>
          </Edit>
        </Section>
      </div>
    </>
  );
}
