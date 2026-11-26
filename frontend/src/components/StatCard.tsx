import type { SensorMeta } from '../types';

interface Props {
  meta: SensorMeta;
  value: number | null | undefined;
  color: string;
}

export function StatCard({ meta, value, color }: Props) {
  const { op, value: limit } = meta.alarm;
  const over = value != null && (op === '>' ? value > limit : value < limit);
  return (
    <div className="card stat">
      <div className="stat-label">
        <span className="swatch" style={{ background: color }} aria-hidden />
        {meta.label}
      </div>
      <div className="stat-value">
        {value == null ? '—' : value.toFixed(meta.digits)}
        <span className="stat-unit">{meta.unit}</span>
      </div>
      <div className={`stat-foot ${over ? 'is-alarm' : ''}`}>
        {over ? '✕ beyond' : 'limit'} {op} {limit} {meta.unit}
      </div>
    </div>
  );
}
