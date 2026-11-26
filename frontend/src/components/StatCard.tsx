import type { SensorLimit, SensorMeta } from '../types';

interface Props {
  meta: SensorMeta;
  limit?: SensorLimit;
  value: number | null | undefined;
  color: string;
}

export function StatCard({ meta, limit, value, color }: Props) {
  const over = value != null && limit != null && (limit.op === '>' ? value > limit.value : value < limit.value);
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
        {limit ? `${over ? '✕ beyond' : 'limit'} ${limit.op} ${limit.value} ${meta.unit}` : ' '}
      </div>
    </div>
  );
}
