import { useState, type ReactNode } from 'react';
import type { HealthResult, LiveReading, MachineConfig, SensorConfig } from '../types';
import { BAND_LABEL, healthBand } from '../types';

type Level = 'good' | 'warning' | 'critical' | 'none';

const LEVEL_VAR: Record<Level, string> = {
  good: 'var(--good)',
  warning: 'var(--warning)',
  critical: 'var(--critical)',
  none: 'var(--muted)',
};
const LEVEL_TEXT: Record<Level, string> = { good: 'normal', warning: 'deviating', critical: 'abnormal', none: 'no data' };

/** σ < 2 normal, 2-4 deviating, >= 4 abnormal. */
export function sigmaLevel(s: number | null | undefined): Level {
  if (s == null || !Number.isFinite(s)) return 'none';
  return s < 2 ? 'good' : s < 4 ? 'warning' : 'critical';
}

/** Is a sensor beyond its plant limit (flags: set)? */
function limitLevel(s: SensorConfig | undefined, v: number | null | undefined): Level {
  if (!s || v == null) return 'none';
  if (!s.limitOp || s.limitValue == null) return 'good';
  const over = s.limitOp === '>' ? v > s.limitValue : v < s.limitValue;
  return over ? 'critical' : 'good';
}

const worst = (...ls: Level[]): Level =>
  ls.includes('critical') ? 'critical' : ls.includes('warning') ? 'warning' : ls.includes('good') ? 'good' : 'none';

/** Readable label for a model feature (sensor key, or the Pi's derived residual). */
function featureLabel(key: string, sensors: SensorConfig[]): string {
  if (key === 'temp_excess') return 'Temperature above expected';
  return sensors.find((s) => s.key === key)?.label ?? key;
}

interface Part {
  id: string;
  name: string;
  level: Level;
  rows: { label: string; value: string; sigma?: number | null; share?: number | null }[];
}

interface Props {
  health: HealthResult | null;
  reading: LiveReading | undefined;
  scorerDown: boolean;
  config: MachineConfig | null;
  untrained?: boolean;
}

export function MachineTwin({ health, reading, scorerDown, config, untrained = false }: Props) {
  const [hover, setHover] = useState<string | null>(null);
  const sensors = config?.sensors ?? [];
  const dev = health?.deviationSigma ?? null;
  const contrib = health?.contributions ?? null;
  const vals = reading?.values ?? {};
  const scored = !scorerDown && !!health;

  const row = (key: string) => {
    const s = sensors.find((x) => x.key === key);
    const v = vals[key];
    return {
      label: featureLabel(key, sensors),
      value: v == null ? '—' : `${v.toFixed(s?.digits ?? 1)}${s?.unit ? ` ${s.unit}` : ''}`,
      sigma: dev?.[key] ?? null,
      share: contrib?.[key] ?? null,
    };
  };
  const sig = (...keys: string[]) => sigmaLevel(Math.max(...keys.map((k) => dev?.[k] ?? -Infinity)));

  const twin = config?.twin ?? 'generic';
  let parts: Part[] = [];
  let svg: ReactNode = null;
  const fillOf = (id: string) => LEVEL_VAR[parts.find((x) => x.id === id)?.level ?? 'none'];
  const fillStyle = (id: string) => ({ fill: fillOf(id), stroke: fillOf(id) });

  const props = (id: string) => ({
    className: `twin-part ${hover === id ? 'is-hover' : ''}`,
    onMouseEnter: () => setHover(id),
    onMouseLeave: () => setHover((h) => (h === id ? null : h)),
    onClick: () => setHover((h) => (h === id ? null : id)),
    onFocus: () => setHover(id),
    onBlur: () => setHover((h) => (h === id ? null : h)),
    tabIndex: 0,
    'aria-label': `${parts.find((x) => x.id === id)?.name}: ${LEVEL_TEXT[parts.find((x) => x.id === id)?.level ?? 'none']}`,
  });

  if (twin === 'pump') {
    parts = [
      { id: 'motor', name: 'Motor windings', level: scored ? sig('temperature', 'current') : 'none', rows: [row('temperature'), row('current')] },
      { id: 'bearing', name: 'Drive-end bearing', level: scored ? sig('vibration') : 'none', rows: [row('vibration')] },
      { id: 'shaft', name: 'Shaft & coupling', level: scored ? sig('rpm') : 'none', rows: [row('rpm')] },
      {
        id: 'pump',
        name: 'Pump',
        level: scored ? (healthBand(health!.healthPct) ?? 'none') : 'none',
        rows: [{ label: 'Health', value: health?.healthPct != null ? `${health.healthPct.toFixed(1)} %` : '—' }],
      },
    ];
    const rpm = vals.rpm ?? 0;
    const vib = vals.vibration ?? 0;
    const spinS = rpm > 0 ? 60 / (rpm / 20) : 0;
    const shakePx = Math.min(4, Math.max(0, (vib - 1.5) * 0.6));
    svg = (
      <svg viewBox="0 0 640 230" className="twin-svg" role="group" aria-label="Pump diagram: motor, bearing, coupling and pump">
        <rect x="20" y="196" width="600" height="12" rx="3" fill="var(--grid)" />
        <g {...props('motor')} role="button">
          <rect x="40" y="60" width="200" height="130" rx="16" fill="var(--surface)" stroke="var(--axis)" strokeWidth="2" />
          {Array.from({ length: 9 }, (_, i) => (
            <rect key={i} x={56 + i * 20} y="52" width="8" height="146" rx="3" fill="var(--grid)" />
          ))}
          <rect x="70" y="82" width="140" height="86" rx="10" className="twin-fill" style={fillStyle('motor')} />
          {Array.from({ length: 6 }, (_, i) => (
            <path key={i} d={`M${82 + i * 22} 88 q 8 37 0 74`} fill="none" stroke="var(--surface)" strokeWidth="3" strokeLinecap="round" opacity="0.8" />
          ))}
          <text x="140" y="40" textAnchor="middle" className="twin-label">
            Motor
          </text>
        </g>
        <g {...props('bearing')} role="button">
          <g className="twin-shake" style={{ ['--shake' as string]: `${shakePx}px` }}>
            <circle cx="272" cy="125" r="30" className="twin-fill" style={fillStyle('bearing')} />
            <circle cx="272" cy="125" r="17" fill="var(--surface)" stroke="var(--axis)" strokeWidth="2" />
            {Array.from({ length: 8 }, (_, i) => {
              const a = (i / 8) * 2 * Math.PI;
              return <circle key={i} cx={272 + 23.5 * Math.cos(a)} cy={125 + 23.5 * Math.sin(a)} r="3.5" fill="var(--surface)" />;
            })}
          </g>
          <text x="272" y="40" textAnchor="middle" className="twin-label">
            Bearing
          </text>
        </g>
        <g {...props('shaft')} role="button">
          <rect x="240" y="117" width="190" height="16" rx="4" fill="var(--axis)" />
          <rect x="330" y="100" width="44" height="50" rx="6" className="twin-fill" style={fillStyle('shaft')} />
          <line x1="352" x2="352" y1="104" y2="146" stroke="var(--surface)" strokeWidth="3" />
          <text x="352" y="40" textAnchor="middle" className="twin-label">
            Coupling
          </text>
        </g>
        <g {...props('pump')} role="button">
          <path d="M 430 125 a 85 85 0 1 1 85 85 l 0 -18 a 67 67 0 1 0 -67 -67 z" className="twin-fill" style={fillStyle('pump')} />
          <rect x="515" y="40" width="95" height="22" rx="4" className="twin-fill" style={fillStyle('pump')} />
          <circle cx="515" cy="125" r="60" fill="var(--surface)" stroke="var(--axis)" strokeWidth="2" />
          <g className="twin-spin" style={{ transformOrigin: '515px 125px', animationDuration: spinS ? `${spinS}s` : '0s', animationPlayState: spinS ? 'running' : 'paused' }}>
            {Array.from({ length: 6 }, (_, i) => (
              <path key={i} d="M 515 125 q 22 -10 40 -40" fill="none" stroke="var(--text-2)" strokeWidth="5" strokeLinecap="round" transform={`rotate(${i * 60} 515 125)`} />
            ))}
            <circle cx="515" cy="125" r="10" fill="var(--text-2)" />
          </g>
          <text x="515" y="30" textAnchor="middle" className="twin-label">
            Pump
          </text>
        </g>
      </svg>
    );
  } else if (twin === 'pi') {
    const S = (k: string) => sensors.find((s) => s.key === k);
    const v = (k: string) => vals[k] ?? null;
    const hasResidual = !!dev && 'temp_excess' in dev;
    parts = [
      {
        id: 'soc',
        name: 'SoC (CPU)',
        level: worst(scored ? sig('temp_excess', 'cpu_temp', 'cpu_freq') : 'none', limitLevel(S('throttled'), v('throttled')), limitLevel(S('cpu_temp'), v('cpu_temp'))),
        rows: [row('cpu_temp'), row('cpu_load'), row('cpu_freq'), ...(hasResidual ? [row('temp_excess')] : [])],
      },
      {
        id: 'cooling',
        name: 'Heatsink & fan',
        level: worst(scored ? sig('temp_excess', 'cpu_temp') : 'none', limitLevel(S('soft_temp_limit'), v('soft_temp_limit'))),
        rows: [row('cpu_temp'), ...(hasResidual ? [row('temp_excess')] : []), row('soft_temp_limit')],
      },
      { id: 'power', name: 'Power input', level: limitLevel(S('undervoltage'), v('undervoltage')), rows: [row('undervoltage'), row('core_volts')] },
      { id: 'ram', name: 'RAM', level: limitLevel(S('mem_used'), v('mem_used')), rows: [row('mem_used')] },
      { id: 'sd', name: 'SD card', level: limitLevel(S('disk_used'), v('disk_used')), rows: [row('disk_used')] },
    ];
    const fanSpins = config?.live?.knobs?.fanOk !== false && v('soft_temp_limit') !== 1;
    svg = (
      <svg viewBox="0 0 640 260" className="twin-svg" role="group" aria-label="Raspberry Pi board diagram">
        <rect x="40" y="30" width="560" height="210" rx="16" fill="color-mix(in srgb, var(--good) 10%, var(--surface))" stroke="var(--axis)" strokeWidth="2" />
        {Array.from({ length: 20 }, (_, i) => (
          <circle key={i} cx={90 + i * 22} cy="48" r="4" fill="var(--axis)" />
        ))}
        <g {...props('soc')} role="button">
          <rect x="180" y="95" width="110" height="110" rx="8" className="twin-fill" style={fillStyle('soc')} />
          <text x="235" y="148" textAnchor="middle" className="twin-label strong">
            {v('cpu_temp') != null ? `${v('cpu_temp')!.toFixed(1)} °C` : 'SoC'}
          </text>
          <text x="235" y="168" textAnchor="middle" className="twin-label">
            {v('cpu_load') != null ? `${v('cpu_load')!.toFixed(0)} % · ${v('cpu_freq')?.toFixed(0) ?? '—'} MHz` : ''}
          </text>
          <text x="235" y="225" textAnchor="middle" className="twin-label">
            CPU
          </text>
        </g>
        <g {...props('cooling')} role="button">
          <circle cx="400" cy="150" r="52" className="twin-fill" style={fillStyle('cooling')} />
          <g className="twin-spin" style={{ transformOrigin: '400px 150px', animationDuration: fanSpins ? '0.8s' : '0s', animationPlayState: fanSpins ? 'running' : 'paused' }}>
            {Array.from({ length: 5 }, (_, i) => (
              <path key={i} d="M 400 150 q 16 -6 30 -32" fill="none" stroke="var(--text-2)" strokeWidth="6" strokeLinecap="round" transform={`rotate(${i * 72} 400 150)`} />
            ))}
          </g>
          <circle cx="400" cy="150" r="9" fill="var(--text-2)" />
          <text x="400" y="225" textAnchor="middle" className="twin-label">
            Heatsink / fan
          </text>
        </g>
        <g {...props('power')} role="button">
          <rect x="60" y="180" width="46" height="34" rx="6" className="twin-fill" style={fillStyle('power')} />
          <text x="83" y="170" textAnchor="middle" className="twin-label">
            Power
          </text>
        </g>
        <g {...props('ram')} role="button">
          <rect x="310" y="70" width="46" height="26" rx="3" className="twin-fill" style={fillStyle('ram')} />
          <text x="333" y="64" textAnchor="middle" className="twin-label">
            RAM
          </text>
        </g>
        <g {...props('sd')} role="button">
          <rect x="40" y="95" width="34" height="56" rx="4" className="twin-fill" style={fillStyle('sd')} />
          <text x="57" y="88" textAnchor="middle" className="twin-label">
            SD
          </text>
        </g>
        <rect x="520" y="70" width="64" height="44" rx="4" fill="var(--axis)" />
        <rect x="520" y="130" width="64" height="44" rx="4" fill="var(--axis)" />
        <text x="552" y="196" textAnchor="middle" className="twin-label">
          USB / LAN
        </text>
      </svg>
    );
  } else {
    // Generic: one tile per sensor, coloured by σ deviation (or by its limit when it is not modelled).
    parts = sensors.map((s) => {
      const vv = vals[s.key];
      const level = s.kind === 'flag' || !s.modelFeature ? limitLevel(s, vv) : scored ? worst(sig(s.key), limitLevel(s, vv)) : limitLevel(s, vv);
      return { id: s.key, name: s.label, level, rows: [row(s.key)] };
    });
  }

  const sorted = contrib ? Object.entries(contrib).sort((a, b) => b[1] - a[1]) : [];
  const waiting = scorerDown || (!health && !untrained);
  const learning = untrained && !scorerDown;
  const legendItems: [Level, string][] = [
    ['good', 'normal'],
    ['warning', 'deviating'],
    ['critical', 'abnormal / over limit'],
  ];

  return (
    <div className={`card twin ${waiting && svg ? 'is-unavailable' : ''}`}>
      <div className="chart-head">
        <div className="chart-title">Digital twin</div>
        <div className="legend small" aria-label="Colour key">
          {legendItems.map(([l, t]) => (
            <span key={l}>
              <i className="lg-dot" style={{ background: LEVEL_VAR[l] }} /> {t}
            </span>
          ))}
        </div>
      </div>

      {learning && (
        <div className="twin-note">Colours come from plant limits and device flags until the model is trained.</div>
      )}
      <div className="twin-stage">
        {svg ?? (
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
        {hover && svg && <TwinTip part={parts.find((x) => x.id === hover)} health={health} />}
        {svg && waiting && <div className="twin-overlay">{scorerDown ? 'Scoring unavailable' : 'Waiting for the first health score…'}</div>}
      </div>

      <div className="drivers">
        <div className="drivers-title">What&apos;s driving the anomaly</div>
        {sorted.length === 0 ? (
          <div className="muted small">{untrained ? 'Available once the model is trained.' : 'No contribution data.'}</div>
        ) : (
          sorted.slice(0, 8).map(([k, v], i) => (
            <div key={k} className="driver-row">
              <span className="driver-name">
                <span className="swatch" style={{ background: `var(--series-${(i % 8) + 1})` }} aria-hidden />
                {featureLabel(k, sensors)}
              </span>
              <span className="driver-track">
                <span className="driver-bar" style={{ width: `${Math.max(1, v * 100)}%`, background: `var(--series-${(i % 8) + 1})` }} />
              </span>
              <span className="driver-val">{(v * 100).toFixed(0)} %</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function TwinTip({ part, health }: { part: Part | undefined; health: HealthResult | null }) {
  if (!part) return null;
  const band = healthBand(health?.healthPct);
  return (
    <div className="twin-tip" role="tooltip">
      <div className="twin-tip-title">
        {part.name} · {LEVEL_TEXT[part.level]}
        {part.id === 'pump' && band ? ` · ${BAND_LABEL[band].label}` : ''}
      </div>
      {part.rows.map((r) => (
        <div key={r.label} className="twin-tip-row">
          <span>{r.label}</span>
          <span>{r.value}</span>
          <span>{r.sigma == null ? '' : `${r.sigma.toFixed(1)} σ`}</span>
          <span>{r.share == null ? '' : `${(r.share * 100).toFixed(0)} % of anomaly`}</span>
        </div>
      ))}
    </div>
  );
}
