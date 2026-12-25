import { BAND_LABEL, healthBand } from '../types';

const BAND_VAR = { good: 'var(--good)', warning: 'var(--warning)', critical: 'var(--critical)' } as const;

/** 270° arc meter for health %. The number is the primary read; the arc and band label support it. */
export function RadialGauge({ value, size = 104, label = 'Health', note }: { value: number | null | undefined; size?: number; label?: string; note?: string }) {
  const band = healthBand(value);
  const r = 42;
  const c = 2 * Math.PI * r;
  const arc = c * 0.75;
  const pct = value == null ? 0 : Math.max(0, Math.min(100, value)) / 100;
  return (
    <div className="gauge" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value ?? undefined}>
      <svg viewBox="5 5 90 82" width={size} height={size * (82 / 90)} aria-hidden>
        <g transform="rotate(135 50 50)">
          <circle cx="50" cy="50" r={r} fill="none" stroke="var(--grid)" strokeWidth="7" strokeLinecap="round" strokeDasharray={`${arc} ${c}`} />
          {value != null && (
            <circle
              cx="50"
              cy="50"
              r={r}
              fill="none"
              stroke={band ? BAND_VAR[band] : 'var(--muted)'}
              strokeWidth="7"
              strokeLinecap="round"
              strokeDasharray={`${arc * pct} ${c}`}
              className="gauge-arc"
            />
          )}
        </g>
        <text x="50" y="57" textAnchor="middle" className="gauge-value" fill="var(--text)">
          {value == null ? '—' : Math.round(value)}
          {value != null && (
            <tspan className="gauge-unit" fill="var(--text-2)">
              %
            </tspan>
          )}
        </text>
      </svg>
      <div className="gauge-side">
        <div className="kpi-label">{label}</div>
        {band ? (
          <span className={`band band-${band}`}>
            {BAND_LABEL[band].icon} {BAND_LABEL[band].label}
          </span>
        ) : (
          note && <span className="kpi-help">{note}</span>
        )}
      </div>
    </div>
  );
}

/**
 * Instrument-style health read-out: a large condensed number over a linear bar with the
 * 40 % (critical) and 80 % (degraded) alarm limits marked as ticks on the scale.
 */
export function HealthReadout({ value, label = 'Health', note }: { value: number | null | undefined; label?: string; note?: string }) {
  const band = healthBand(value);
  const pct = value == null ? 0 : Math.max(0, Math.min(100, value));
  return (
    <div className={`readout ${band ? `readout-${band}` : 'readout-none'}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value ?? undefined}>
      <div className="readout-top">
        <span className="readout-value">
          {value == null ? '—' : Math.round(value)}
          {value != null && <span className="readout-unit">%</span>}
        </span>
        <span className="readout-label">
          {label}
          {band && (
            <span className="readout-band">
              {BAND_LABEL[band].icon} {BAND_LABEL[band].label}
            </span>
          )}
          {!band && note && <span className="readout-band">{note}</span>}
        </span>
      </div>
      <div className="readout-scale" aria-hidden>
        <span className="readout-track">
          <span className="readout-fill" style={{ transform: `translateX(${pct - 100}%)` }} />
        </span>
        <span className="readout-tick" style={{ left: '40%' }} />
        <span className="readout-tick" style={{ left: '80%' }} />
      </div>
    </div>
  );
}

/** Tiny health trend (0-100 fixed scale) with the 80 % line; the card title names the series. */
export function Sparkline({ points, width = 220, height = 44 }: { points: { ts: string; health: number | null }[]; width?: number; height?: number }) {
  const valid = points.filter((p) => p.health != null);
  if (valid.length < 2) {
    return (
      <div className="spark-empty muted small" style={{ height }}>
        No health history yet
      </div>
    );
  }
  const t0 = Date.parse(valid[0].ts);
  const t1 = Date.parse(valid[valid.length - 1].ts);
  const x = (ts: string) => ((Date.parse(ts) - t0) / Math.max(1, t1 - t0)) * (width - 4) + 2;
  const y = (h: number) => height - 3 - (h / 100) * (height - 6);
  const d = valid.map((p, i) => `${i ? 'L' : 'M'}${x(p.ts).toFixed(1)},${y(p.health!).toFixed(1)}`).join('');
  const last = valid[valid.length - 1];
  return (
    <svg className="spark" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} preserveAspectRatio="none" role="img"
      aria-label={`Health over the last 10 minutes, now ${Math.round(last.health!)} %`}>
      <title>{`Health, last 10 min: ${Math.round(last.health!)} % now`}</title>
      <line x1="0" x2={width} y1={y(80)} y2={y(80)} stroke="var(--axis)" strokeDasharray="3 3" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      <path d={d} fill="none" stroke="var(--spark, var(--series-1))" strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      <circle cx={x(last.ts)} cy={y(last.health!)} r="3" fill="var(--spark, var(--series-1))" stroke="var(--surface)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
