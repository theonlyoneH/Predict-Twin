import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { LiveReading, SensorLimit, SensorMeta } from '../types';

interface Props {
  meta: SensorMeta;
  limit?: SensorLimit;
  data: LiveReading[];
  color: string;
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const fmtTime = (ts: string) => timeFmt.format(new Date(ts));

/** One sensor, one series: the card title names it, so no legend box. */
export function SensorChart({ meta, limit, data, color }: Props) {
  return (
    <div className="card chart">
      <div className="chart-title">
        {meta.label} <span className="muted">({meta.unit}, last {data.length} s)</span>
      </div>
      <div className="chart-body">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
            <CartesianGrid stroke="var(--grid)" vertical={false} />
            <XAxis
              dataKey="ts"
              tickFormatter={fmtTime}
              minTickGap={60}
              stroke="var(--axis)"
              tick={{ fill: 'var(--muted)', fontSize: 11 }}
              tickLine={false}
            />
            <YAxis
              domain={['auto', 'auto']}
              width={48}
              stroke="var(--axis)"
              tick={{ fill: 'var(--muted)', fontSize: 11 }}
              tickLine={false}
              axisLine={false}
              tickFormatter={(v: number) => v.toFixed(meta.digits === 0 ? 0 : 1)}
            />
            {limit && (
              <ReferenceLine
                y={limit.value}
                stroke="var(--critical)"
                strokeWidth={1}
                ifOverflow="hidden"
                label={{ value: limit.note, position: 'insideTopRight', fill: 'var(--text-2)', fontSize: 11 }}
              />
            )}
            <Tooltip
              isAnimationActive={false}
              cursor={{ stroke: 'var(--axis)', strokeWidth: 1 }}
              contentStyle={{
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                borderRadius: 8,
                color: 'var(--text)',
                fontSize: 12,
              }}
              labelFormatter={(ts: string) => fmtTime(ts)}
              formatter={(v: number) => [`${v.toFixed(meta.digits)} ${meta.unit}`, meta.label]}
            />
            <Line
              type={meta.kind === 'flag' ? 'stepAfter' : 'monotone'}
              dataKey={(r: LiveReading) => r.values?.[meta.key] ?? null}
              stroke={color}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              dot={false}
              activeDot={{ r: 4, stroke: 'var(--surface)', strokeWidth: 2 }}
              isAnimationActive={false}
              connectNulls={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
