import { useState } from 'react';
import { CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { historySpanDays } from '../hooks/useData';
import type { HealthHistoryPoint } from '../types';
import { downloadCsv, fmtDateTime } from '../util';
import { IconChart, IconDownload, IconTable } from './icons';
import { Button, Segmented, Skeleton } from './ui';

const RANGES = { '7d': { label: '7 days', days: 7 }, '30d': { label: '30 days', days: 30 } } as const;
type HistoryRange = keyof typeof RANGES;

/** "3.5 days", "6 h", "40 min": how much history there is. */
export function formatSpan(days: number): string {
  if (days >= 2) return `${days < 10 ? days.toFixed(1).replace(/\.0$/, '') : Math.round(days)} days`;
  const h = days * 24;
  if (h >= 1) return `${Math.round(h)} h`;
  return `${Math.round(h * 60)} min`;
}

interface Props {
  points: HealthHistoryPoint[] | null;
  error?: string | null;
  machineName?: string;
  /** "now" for the x axis; tests pass a fixed time. */
  nowMs?: number;
}

/**
 * Long-term health: mean and worst health per 10 minutes over the last 7 or 30 days. This is the history the
 * real-speed remaining-life estimate is fitted on, so it is the chart to look at for slow wear.
 */
export function HealthHistoryCard({ points, error, machineName, nowMs }: Props) {
  const [range, setRange] = useState<HistoryRange>('7d');
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const now = nowMs ?? Date.now();
  const fromMs = now - RANGES[range].days * 86_400_000;
  const shown = (points ?? []).filter((p) => Date.parse(p.ts) >= fromMs);
  const data = shown.map((p) => ({ t: Date.parse(p.ts), mean: p.healthPct, min: p.healthMin }));
  const span = historySpanDays(points);
  const lowest = shown.length ? Math.min(...shown.map((p) => p.healthMin)) : null;
  const fmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

  let body;
  if (error) body = <div className="empty muted">Long-term history is not available: {error}</div>;
  else if (!points) body = <Skeleton height="100%" />;
  else if (!points.length)
    body = (
      <div className="empty muted">
        No long-term history yet. One point is stored every 10 minutes while the machine is scored; the remaining-life
        estimate at real speed is fitted on this history.
      </div>
    );
  else if (!shown.length) body = <div className="empty muted">No history in the last {RANGES[range].label}.</div>;
  else if (view === 'table')
    body = (
      <div className="table-wrap table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>10 minutes from</th>
              <th className="num">Mean health %</th>
              <th className="num">Lowest health %</th>
              <th className="num">Scores</th>
            </tr>
          </thead>
          <tbody>
            {[...shown].reverse().map((p) => (
              <tr key={p.ts}>
                <td className="nowrap">{fmtDateTime.format(new Date(p.ts))}</td>
                <td className="num">{p.healthPct.toFixed(1)}</td>
                <td className="num">{p.healthMin.toFixed(1)}</td>
                <td className="num">{p.n}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  else
    body = (
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 12, right: 16, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="var(--grid)" vertical={false} />
          <XAxis
            dataKey="t"
            type="number"
            scale="time"
            domain={[fromMs, now]}
            tickFormatter={(t: number) => fmt.format(t)}
            minTickGap={50}
            stroke="var(--axis)"
            tick={{ fill: 'var(--muted)', fontSize: 11 }}
            tickLine={false}
          />
          <YAxis domain={[0, 100]} ticks={[0, 20, 40, 60, 80, 100]} width={36} stroke="var(--axis)" tick={{ fill: 'var(--muted)', fontSize: 11 }} tickLine={false} axisLine={false} unit="%" />
          <ReferenceLine y={80} stroke="var(--axis)" strokeDasharray="4 4" />
          <ReferenceLine y={40} stroke="var(--axis)" strokeDasharray="4 4" />
          <Line type="monotone" dataKey="min" name="Lowest" stroke="var(--series-1)" strokeOpacity={0.55} strokeWidth={1.5} strokeDasharray="4 3" dot={false} isAnimationActive={false} connectNulls={false} />
          <Line type="monotone" dataKey="mean" name="Mean" stroke="var(--series-1)" strokeWidth={2} dot={false} isAnimationActive={false} connectNulls={false} activeDot={{ r: 4, stroke: 'var(--surface)', strokeWidth: 2 }} />
          <Tooltip
            isAnimationActive={false}
            cursor={{ stroke: 'var(--axis)', strokeWidth: 1 }}
            contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)', fontSize: 12 }}
            labelFormatter={(t: number) => fmtDateTime.format(t)}
            formatter={(v: number, name: string) => [`${v.toFixed(1)} %`, `${name} health`]}
          />
        </ComposedChart>
      </ResponsiveContainer>
    );

  return (
    <section className="card health-chart" aria-label="Long-term health">
      <div className="chart-head">
        <div>
          <div className="chart-title">Long-term health</div>
          <div className="muted small">
            {points?.length
              ? `${formatSpan(span)} of history · one point per 10 min${lowest != null ? ` · lowest ${lowest.toFixed(0)} % in range` : ''}`
              : 'One point per 10 minutes'}
          </div>
        </div>
        <div className="bar-actions">
          <Segmented
            label="History range"
            value={range}
            onChange={setRange}
            options={(Object.keys(RANGES) as HistoryRange[]).map((r) => ({ value: r, label: RANGES[r].label }))}
          />
          <Segmented
            label="View"
            value={view}
            onChange={setView}
            options={[
              { value: 'chart', label: <IconChart size={16} />, title: 'Chart' },
              { value: 'table', label: <IconTable size={16} />, title: 'Table' },
            ]}
          />
          <Button
            size="sm"
            variant="ghost"
            icon={<IconDownload size={16} />}
            disabled={!shown.length}
            aria-label="Download CSV"
            onClick={() =>
              downloadCsv(
                `${machineName ?? 'machine'}-health-history-${range}.csv`,
                [
                  { key: 'ts', label: 'bucket start' },
                  { key: 'healthPct', label: 'mean health %' },
                  { key: 'healthMin', label: 'lowest health %' },
                  { key: 'n', label: 'scores' },
                ],
                shown as never,
              )
            }
          />
        </div>
      </div>
      <div className="legend legend-row" aria-label="Legend">
        <span>
          <i className="lg-line" style={{ background: 'var(--series-1)' }} /> Mean health
        </span>
        <span>
          <i className="lg-marker dashed" /> Lowest in 10 min
        </span>
      </div>
      <div className="health-chart-body">{body}</div>
    </section>
  );
}
