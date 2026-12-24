import { memo } from 'react';
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { LiveReading, SensorLimit, SensorMeta } from '../types';
import { ACTIVE_DOT, GRID, TOOLTIP, X_AXIS, Y_AXIS } from './chartTheme';

interface Props {
  meta: SensorMeta;
  limit?: SensorLimit;
  data: LiveReading[];
  color: string;
  /** "30 min", "24 h"; not given for the live buffer, which holds one reading per second. */
  span?: string;
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const fmtTime = (ts: string) => timeFmt.format(new Date(ts));

/** One sensor, one series: the card title names it, so no legend box. */
function Chart({ meta, limit, data, color, span }: Props) {
  const flag = meta.kind === 'flag';
  const hasData = data.some((r) => r.values?.[meta.key] != null);
  return (
    <div className="card chart">
      <div className="chart-title">
        <span className="swatch" style={{ background: color }} aria-hidden /> {meta.label}{' '}
        <span className="muted">({[meta.unit, span ? `last ${span}` : `last ${data.length} s`].filter(Boolean).join(', ')})</span>
      </div>
      <div className="chart-body">
        {!hasData ? (
          <div className="empty muted">No readings in this range yet.</div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
              <CartesianGrid {...GRID} />
              <XAxis dataKey="ts" tickFormatter={fmtTime} minTickGap={60} {...X_AXIS} />
              <YAxis
                domain={flag ? [0, 1] : ['auto', 'auto']}
                ticks={flag ? [0, 1] : undefined}
                width={48}
                {...Y_AXIS}
                tickFormatter={(v: number) => v.toFixed(meta.digits === 0 ? 0 : 1)}
              />
              {limit && (
                <ReferenceLine
                  y={limit.value}
                  stroke="var(--critical)"
                  strokeWidth={1.5}
                  strokeDasharray="6 3"
                  ifOverflow="hidden"
                  label={{ value: limit.note, position: 'insideTopRight', fill: 'var(--text-2)', fontSize: 11 }}
                />
              )}
              <Tooltip
                {...TOOLTIP}
                labelFormatter={(ts: string) => fmtTime(ts)}
                formatter={(v: number) => [`${v.toFixed(meta.digits)} ${meta.unit}`, meta.label]}
              />
              <Line
                type={flag ? 'stepAfter' : 'monotone'}
                dataKey={(r: LiveReading) => r.values?.[meta.key] ?? null}
                stroke={color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                dot={false}
                activeDot={ACTIVE_DOT}
                isAnimationActive={false}
                connectNulls={false}
              />
            </LineChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}

/** Redraws when its data changes; a longer range does so every 15 s, not on every live reading. */
export const SensorChart = memo(Chart, (a, b) => a.data === b.data && a.meta === b.meta && a.color === b.color && a.span === b.span);
