/**
 * Pi lab (/pi-lab, not linked from the menu): a test page for one Raspberry Pi 4B where the
 * temperature, network interfaces, USB ports and processes are typed in by the user.
 * Everything here is labelled "Test input"; nothing is read from a device.
 * Kept in the browser (localStorage) only. Lives on branch test/pi-lab.
 */
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { PageHeader } from '../components/Shell';
import { Button } from '../components/ui';
import { buildParts, LEVEL_VAR, PI_TEMP_HOT, PI_TEMP_WARN, piTempLevel } from '../components/twin3d/parts';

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
const PORTS = ['USB 3.0 (blue) top', 'USB 3.0 (blue) bottom', 'USB 2.0 (black) top', 'USB 2.0 (black) bottom'];

const DEFAULT: Lab = {
  host: 'raspberrypi',
  baseTemp: 62,
  swing: 3,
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
    return raw ? { ...DEFAULT, ...(JSON.parse(raw) as Partial<Lab>) } : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

const num = (s: string, d = 0) => (Number.isFinite(Number(s)) && s.trim() !== '' ? Number(s) : d);

function Tag() {
  return (
    <span className="badge" style={{ background: 'var(--surface-3)', borderRadius: 6, padding: '2px 8px', fontSize: 12, fontWeight: 600 }}>
      Test input
    </span>
  );
}

function Section({ title, children, actions }: { title: string; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="card" style={{ display: 'grid', gap: 12 }}>
      <div className="chart-head">
        <div className="chart-title" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {title} <Tag />
        </div>
        {actions}
      </div>
      {children}
    </div>
  );
}

const cell: React.CSSProperties = { padding: '4px 6px', textAlign: 'left' };

export function PiLabPage() {
  const [lab, setLab] = useState<Lab>(load);
  const [series, setSeries] = useState<{ t: number; temp: number }[]>([]);
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => localStorage.setItem(KEY, JSON.stringify(lab)), [lab]);

  // Temperature = entered base ± entered swing (sine over the entered period, plus a little jitter).
  useEffect(() => {
    const t0 = Date.now();
    const id = setInterval(() => {
      const t = (Date.now() - t0) / 1000;
      const temp = Math.round((lab.baseTemp + lab.swing * Math.sin((2 * Math.PI * t) / Math.max(2, lab.periodS)) + (Math.random() - 0.5) * 0.3) * 10) / 10;
      setNow(temp);
      setSeries((s) => [...s.slice(-119), { t: Math.round(t), temp }]);
    }, 1000);
    return () => clearInterval(id);
  }, [lab.baseTemp, lab.swing, lab.periodS]);

  const set = <K extends keyof Lab>(k: K, v: Lab[K]) => setLab((l) => ({ ...l, [k]: v }));
  const temp = now ?? lab.baseTemp;
  const freq = temp >= 85 ? 600 : temp >= 80 ? 1000 : lab.cpuLoad > 15 ? 1500 : 600;
  const values: Record<string, number | null> = {
    cpu_temp: temp,
    cpu_load: lab.cpuLoad,
    cpu_freq: freq,
    soft_temp_limit: temp >= 80 ? 1 : 0,
    throttled: temp >= 85 ? 1 : 0,
  };
  const sensors = [
    { key: 'cpu_temp', label: 'CPU temperature', unit: '°C', digits: 1 },
    { key: 'cpu_load', label: 'CPU load', unit: '%', digits: 0 },
    { key: 'cpu_freq', label: 'CPU clock', unit: 'MHz', digits: 0 },
  ];
  const parts = useMemo(() => buildParts({ twin: 'pi', sensors, values, health: null, scored: false, spec: null }), [temp, lab.cpuLoad]); // eslint-disable-line react-hooks/exhaustive-deps
  const lo = series.length ? Math.min(...series.map((p) => p.temp)) : null;
  const hi = series.length ? Math.max(...series.map((p) => p.temp)) : null;
  const level = piTempLevel(temp);

  const updIface = (i: number, patch: Partial<Iface>) => set('ifaces', lab.ifaces.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const updProc = (i: number, patch: Partial<Proc>) => set('procs', lab.procs.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  return (
    <>
      <PageHeader
        title={<span style={{ display: 'inline-flex', gap: 10, alignItems: 'center' }}>Pi lab · {lab.host} <Tag /></span>}
        subtitle="Raspberry Pi 4B test page. All values below are entered by hand."
        actions={
          <Button size="sm" variant="ghost" onClick={() => { setLab(DEFAULT); setSeries([]); }}>
            Reset
          </Button>
        }
      />

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.3fr) minmax(0, 1fr)', gap: 16, alignItems: 'start' }}>
        <div className="card">
          <div className="chart-head">
            <div className="chart-title">Digital twin</div>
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
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
            <label className="field">Base temperature (°C)<input type="number" value={lab.baseTemp} onChange={(e) => set('baseTemp', num(e.target.value, lab.baseTemp))} /></label>
            <label className="field">Fluctuation ± (°C)<input type="number" min={0} value={lab.swing} onChange={(e) => set('swing', Math.max(0, num(e.target.value, lab.swing)))} /></label>
            <label className="field">Period (s)<input type="number" min={2} value={lab.periodS} onChange={(e) => set('periodS', Math.max(2, num(e.target.value, lab.periodS)))} /></label>
            <label className="field">CPU load (%)<input type="number" min={0} max={100} value={lab.cpuLoad} onChange={(e) => set('cpuLoad', Math.min(100, Math.max(0, num(e.target.value, lab.cpuLoad))))} /></label>
            <label className="field">Hostname<input type="text" value={lab.host} onChange={(e) => set('host', e.target.value)} /></label>
            <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 22 }}>
              <input type="checkbox" checked={lab.hasFan} onChange={(e) => set('hasFan', e.target.checked)} /> Fan fitted
            </label>
          </div>
          <div style={{ height: 160 }}>
            <ResponsiveContainer>
              <LineChart data={series} margin={{ top: 6, right: 8, bottom: 0, left: -18 }}>
                <XAxis dataKey="t" tick={{ fontSize: 11 }} unit="s" />
                <YAxis domain={['dataMin - 2', 'dataMax + 2']} tick={{ fontSize: 11 }} allowDecimals={false} />
                <Tooltip formatter={(v: number) => `${v.toFixed(1)} °C`} labelFormatter={(l) => `${l} s`} />
                <ReferenceLine y={PI_TEMP_WARN} stroke="var(--warning)" strokeDasharray="4 4" />
                <ReferenceLine y={PI_TEMP_HOT} stroke="var(--critical)" strokeDasharray="4 4" />
                <Line type="monotone" dataKey="temp" stroke="var(--series-1)" dot={false} isAnimationActive={false} strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <div className="muted small">
            min {lo?.toFixed(1) ?? '—'} °C · max {hi?.toFixed(1) ?? '—'} °C · swing {lo != null && hi != null ? (hi - lo).toFixed(1) : '—'} °C ·
            amber ≥ {PI_TEMP_WARN} °C, red ≥ {PI_TEMP_HOT} °C, clock capped ≥ 80 °C
          </div>
        </Section>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 16, marginTop: 16 }}>
        <Section
          title="Network interfaces"
          actions={<Button size="sm" onClick={() => set('ifaces', [...lab.ifaces, { name: `wlan${lab.ifaces.filter((x) => x.name.startsWith('wlan')).length}`, driver: '', state: 'DOWN', ip: '' }])}>Add</Button>}
        >
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead><tr><th style={cell}>Name</th><th style={cell}>Driver</th><th style={cell}>State</th><th style={cell}>IP</th><th /></tr></thead>
            <tbody>
              {lab.ifaces.map((x, i) => (
                <tr key={i}>
                  <td style={cell}><input type="text" value={x.name} onChange={(e) => updIface(i, { name: e.target.value })} style={{ width: 80 }} /></td>
                  <td style={cell}><input type="text" value={x.driver} onChange={(e) => updIface(i, { driver: e.target.value })} style={{ width: 100 }} /></td>
                  <td style={cell}>
                    <select value={x.state} onChange={(e) => updIface(i, { state: e.target.value as Iface['state'] })}>
                      <option>UP</option><option>DOWN</option>
                    </select>
                  </td>
                  <td style={cell}><input type="text" value={x.ip} placeholder="—" onChange={(e) => updIface(i, { ip: e.target.value })} style={{ width: 120 }} /></td>
                  <td style={cell}><Button size="sm" variant="ghost" aria-label={`Remove ${x.name}`} onClick={() => set('ifaces', lab.ifaces.filter((_, j) => j !== i))}>✕</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section title="USB ports">
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead><tr><th style={cell}>Port</th><th style={cell}>Device (empty = free)</th><th style={cell}>Status</th></tr></thead>
            <tbody>
              {lab.usb.map((u, i) => (
                <tr key={u.port}>
                  <td style={cell}>{u.port}</td>
                  <td style={cell}>
                    <input type="text" value={u.device} placeholder="e.g. TP-Link TL-WN725N" style={{ width: '100%' }}
                      onChange={(e) => set('usb', lab.usb.map((p, j) => (j === i ? { ...p, device: e.target.value } : p)))} />
                  </td>
                  <td style={cell}>
                    <span className={u.device.trim() ? '' : 'muted'} style={{ fontWeight: 600, color: u.device.trim() ? 'var(--good)' : undefined }}>{u.device.trim() ? 'occupied' : 'free'}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="muted small">{lab.usb.filter((u) => u.device.trim()).length} of 4 ports occupied</div>
        </Section>
      </div>

      <div style={{ marginTop: 16 }}>
        <Section
          title="Running processes"
          actions={<Button size="sm" onClick={() => set('procs', [...lab.procs, { pid: 1000 + Math.floor(Math.random() * 30000), user: 'pi', cmd: '', cpu: 0, mem: 0 }])}>Add</Button>}
        >
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead><tr><th style={cell}>PID</th><th style={cell}>User</th><th style={cell}>Command</th><th style={cell}>%CPU</th><th style={cell}>%MEM</th><th /></tr></thead>
            <tbody>
              {lab.procs.map((p, i) => (
                <tr key={i}>
                  <td style={cell}><input type="number" value={p.pid} onChange={(e) => updProc(i, { pid: num(e.target.value, p.pid) })} style={{ width: 80 }} /></td>
                  <td style={cell}><input type="text" value={p.user} onChange={(e) => updProc(i, { user: e.target.value })} style={{ width: 70 }} /></td>
                  <td style={cell}><input type="text" value={p.cmd} placeholder="python3 script.py" onChange={(e) => updProc(i, { cmd: e.target.value })} style={{ width: '100%' }} /></td>
                  <td style={cell}><input type="number" value={p.cpu} onChange={(e) => updProc(i, { cpu: num(e.target.value, p.cpu) })} style={{ width: 70 }} /></td>
                  <td style={cell}><input type="number" value={p.mem} onChange={(e) => updProc(i, { mem: num(e.target.value, p.mem) })} style={{ width: 70 }} /></td>
                  <td style={cell}><Button size="sm" variant="ghost" aria-label={`Remove ${p.cmd || p.pid}`} onClick={() => set('procs', lab.procs.filter((_, j) => j !== i))}>✕</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      </div>
    </>
  );
}
