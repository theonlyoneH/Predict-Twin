import { useState } from 'react';
import type { HealthResult, LiveReading, SensorKey } from '../types';
import { BAND_LABEL, healthBand, SENSORS } from '../types';

type Part = 'motor' | 'bearing' | 'shaft' | 'pump';
type Level = 'good' | 'warning' | 'critical' | 'none';

const LEVEL_VAR: Record<Level, string> = {
  good: 'var(--good)',
  warning: 'var(--warning)',
  critical: 'var(--critical)',
  none: 'var(--muted)',
};
const LEVEL_TEXT: Record<Exclude<Level, 'none'>, string> = { good: 'normal', warning: 'deviating', critical: 'abnormal' };

/** σ < 2 normal, 2-4 deviating, >= 4 abnormal. */
export function sigmaLevel(s: number | null | undefined): Level {
  if (s == null) return 'none';
  return s < 2 ? 'good' : s < 4 ? 'warning' : 'critical';
}

const PART_SENSORS: Record<Part, SensorKey[]> = {
  motor: ['temperature', 'current'],
  bearing: ['vibration'],
  shaft: ['rpm'],
  pump: [],
};
const PART_NAME: Record<Part, string> = {
  motor: 'Motor windings',
  bearing: 'Drive-end bearing',
  shaft: 'Shaft & coupling',
  pump: 'Pump',
};

interface Props {
  health: HealthResult | null;
  reading: LiveReading | undefined;
  scorerDown: boolean;
}

export function MachineTwin({ health, reading, scorerDown }: Props) {
  const [hover, setHover] = useState<Part | null>(null);
  const dev = health?.deviationSigma ?? null;
  const contrib = health?.contributions ?? null;
  const unavailable = scorerDown || !health;

  const partLevel = (p: Part): Level => {
    if (unavailable) return 'none';
    if (p === 'pump') return healthBand(health!.healthPct) ?? 'none';
    if (!dev) return 'none';
    return sigmaLevel(Math.max(...PART_SENSORS[p].map((k) => dev[k] ?? 0)));
  };
  const fill = (p: Part) => LEVEL_VAR[partLevel(p)];

  const rpm = reading?.rpm ?? 0;
  const vib = reading?.vibration ?? 0;
  // One impeller turn per 60 / (rpm / 20) s: slowed 20x so the rotation stays readable.
  const spinS = rpm > 0 ? 60 / (rpm / 20) : 0;
  const shakePx = Math.min(4, Math.max(0, (vib - 1.5) * 0.6));

  const props = (p: Part) => ({
    className: `twin-part ${hover === p ? 'is-hover' : ''}`,
    onMouseEnter: () => setHover(p),
    onMouseLeave: () => setHover((h) => (h === p ? null : h)),
    onClick: () => setHover((h) => (h === p ? null : p)),
    onFocus: () => setHover(p),
    onBlur: () => setHover((h) => (h === p ? null : h)),
    tabIndex: 0,
    role: 'button',
    'aria-label': `${PART_NAME[p]}: ${partLevel(p) === 'none' ? 'no data' : partLevel(p)}`,
  });

  const sorted = contrib ? SENSORS.map((s, i) => ({ s, i, v: contrib[s.key] ?? 0 })).sort((a, b) => b.v - a.v) : [];

  return (
    <div className={`card twin ${unavailable ? 'is-unavailable' : ''}`}>
      <div className="chart-head">
        <div className="chart-title">Digital twin</div>
        <div className="legend small" aria-label="Colour key">
          <span><i className="lg-dot" style={{ background: 'var(--good)' }} /> σ &lt; 2 normal</span>
          <span><i className="lg-dot" style={{ background: 'var(--warning)' }} /> 2-4 deviating</span>
          <span><i className="lg-dot" style={{ background: 'var(--critical)' }} /> ≥ 4 abnormal</span>
        </div>
      </div>

      <div className="twin-stage">
        <svg viewBox="0 0 640 230" className="twin-svg" role="group" aria-label="Machine diagram: motor, bearing, shaft and pump">
          {/* base plate */}
          <rect x="20" y="196" width="600" height="12" rx="3" fill="var(--grid)" />

          {/* motor: housing with cooling fins + stator windings */}
          <g {...props('motor')}>
            <rect x="40" y="60" width="200" height="130" rx="16" fill="var(--surface)" stroke="var(--axis)" strokeWidth="2" />
            {Array.from({ length: 9 }, (_, i) => (
              <rect key={i} x={56 + i * 20} y="52" width="8" height="146" rx="3" fill="var(--grid)" />
            ))}
            <rect x="70" y="82" width="140" height="86" rx="10" className="twin-fill" style={{ fill: fill('motor'), stroke: fill('motor') }} />
            {Array.from({ length: 6 }, (_, i) => (
              <path key={i} d={`M${82 + i * 22} 88 q 8 37 0 74`} fill="none" stroke="var(--surface)" strokeWidth="3" strokeLinecap="round" opacity="0.8" />
            ))}
            <text x="140" y="40" textAnchor="middle" className="twin-label">Motor</text>
          </g>

          {/* drive-end bearing */}
          <g {...props('bearing')}>
            <g className="twin-shake" style={{ ['--shake' as string]: `${shakePx}px` }}>
              <circle cx="272" cy="125" r="30" className="twin-fill" style={{ fill: fill('bearing'), stroke: fill('bearing') }} />
              <circle cx="272" cy="125" r="17" fill="var(--surface)" stroke="var(--axis)" strokeWidth="2" />
              {Array.from({ length: 8 }, (_, i) => {
                const a = (i / 8) * 2 * Math.PI;
                return <circle key={i} cx={272 + 23.5 * Math.cos(a)} cy={125 + 23.5 * Math.sin(a)} r="3.5" fill="var(--surface)" />;
              })}
            </g>
            <text x="272" y="40" textAnchor="middle" className="twin-label">Bearing</text>
          </g>

          {/* shaft + coupling */}
          <g {...props('shaft')}>
            <rect x="240" y="117" width="190" height="16" rx="4" fill="var(--axis)" />
            <rect x="330" y="100" width="44" height="50" rx="6" className="twin-fill" style={{ fill: fill('shaft'), stroke: fill('shaft') }} />
            <line x1="352" x2="352" y1="104" y2="146" stroke="var(--surface)" strokeWidth="3" />
            <text x="352" y="40" textAnchor="middle" className="twin-label">Coupling</text>
          </g>

          {/* pump: volute + rotating impeller */}
          <g {...props('pump')}>
            <path d="M 430 125 a 85 85 0 1 1 85 85 l 0 -18 a 67 67 0 1 0 -67 -67 z" className="twin-fill" style={{ fill: fill('pump'), stroke: fill('pump') }} />
            <rect x="515" y="40" width="95" height="22" rx="4" className="twin-fill" style={{ fill: fill('pump'), stroke: fill('pump') }} />
            <circle cx="515" cy="125" r="60" fill="var(--surface)" stroke="var(--axis)" strokeWidth="2" />
            <g className="twin-spin" style={{ animationDuration: spinS ? `${spinS}s` : '0s', animationPlayState: spinS ? 'running' : 'paused' }}>
              {Array.from({ length: 6 }, (_, i) => (
                <path key={i} d="M 515 125 q 22 -10 40 -40" fill="none" stroke="var(--text-2)" strokeWidth="5" strokeLinecap="round" transform={`rotate(${i * 60} 515 125)`} />
              ))}
              <circle cx="515" cy="125" r="10" fill="var(--text-2)" />
            </g>
            <text x="515" y="30" textAnchor="middle" className="twin-label">Pump</text>
          </g>
        </svg>

        {hover && !unavailable && <TwinTooltip part={hover} health={health!} reading={reading} level={partLevel(hover)} />}
        {unavailable && <div className="twin-overlay">{scorerDown ? 'Scoring unavailable' : 'Waiting for the first health score…'}</div>}
      </div>

      <div className="drivers">
        <div className="drivers-title">What&apos;s driving the anomaly</div>
        {sorted.length === 0 ? (
          <div className="muted small">No contribution data{health?.modelVersion === 'v1' ? ' (v1 model has none)' : ''}.</div>
        ) : (
          sorted.map(({ s, i, v }) => (
            <div key={s.key} className="driver-row">
              <span className="driver-name">
                <span className="swatch" style={{ background: `var(--series-${i + 1})` }} aria-hidden />
                {s.label}
              </span>
              <span className="driver-track">
                <span className="driver-bar" style={{ width: `${Math.max(1, v * 100)}%`, background: `var(--series-${i + 1})` }} />
              </span>
              <span className="driver-val">{(v * 100).toFixed(0)} %</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

function TwinTooltip({ part, health, reading, level }: { part: Part; health: HealthResult; reading: LiveReading | undefined; level: Level }) {
  const band = healthBand(health.healthPct);
  return (
    <div className="twin-tip" role="tooltip">
      <div className="twin-tip-title">{PART_NAME[part]}</div>
      {part === 'pump' ? (
        <div>
          Health {health.healthPct?.toFixed(1)} %{band && ` · ${BAND_LABEL[band].icon} ${BAND_LABEL[band].label}`}
        </div>
      ) : (
        PART_SENSORS[part].map((k) => {
          const meta = SENSORS.find((s) => s.key === k)!;
          const v = reading?.[k];
          const sigma = health.deviationSigma?.[k];
          const c = health.contributions?.[k];
          return (
            <div key={k} className="twin-tip-row">
              <span>{meta.label}</span>
              <span>{v == null ? '—' : `${v.toFixed(meta.digits)} ${meta.unit}`}</span>
              <span>{sigma == null ? '—' : `${sigma.toFixed(1)} σ`}</span>
              <span>{c == null ? '—' : `${(c * 100).toFixed(0)} % of anomaly`}</span>
            </div>
          );
        })
      )}
      {level !== 'none' && part !== 'pump' && <div className="muted small">Status: {LEVEL_TEXT[level]}</div>}
    </div>
  );
}
