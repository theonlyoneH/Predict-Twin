import { useState } from 'react';
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { HealthPoint } from '../hooks/useData';
import type { Alert } from '../types';
import { downloadCsv, fmtDateTime } from '../util';
import { IconChart, IconDownload, IconTable } from './icons';
import { Button, Segmented } from './ui';

interface Props {
  points: HealthPoint[];
  alerts: Alert[];
  fromMs: number;
  toMs: number;
  showSeconds: boolean;
  filename?: string;
  /** Extra controls in the header (e.g. the range selector). */
  controls?: React.ReactNode;
  /** Machine has no model yet: explain instead of "is the scorer running?". */
  untrained?: boolean;
}

const SHORT: Record<string, string> = {
  AI_EARLY_WARNING: 'AI early warning',
  AI_HEALTH_LOW: 'Health < 80',
  AI_HEALTH_CRITICAL: 'Health < 40',
  AI_RISK_HIGH: 'Risk > 60',
  TH_TEMP: 'Temp limit',
  TH_VIB: 'Vibration limit',
  TH_CURRENT: 'Current limit',
  TH_RPM: 'Speed limit',
  SYS_STALE: 'No data',
  SYS_SCORER_DOWN: 'Scorer down',
};
export const ruleLabel = (id: string) => SHORT[id] ?? id;

/**
 * Health % (line) and failure risk % (area) on one 0-100 % axis, with the 80/40
 * bands and a vertical marker per alert: AI alerts solid, plant-limit alerts dashed.
 * The main review visual: the AI marker lands well before the threshold markers.
 */
export function HealthChart({ points, alerts, fromMs, toMs, showSeconds, filename = 'health.csv', controls, untrained = false }: Props) {
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const data = points.map((p) => ({ t: Date.parse(p.ts), health: p.health, risk: p.risk }));
  const fmt = new Intl.DateTimeFormat(undefined, showSeconds ? { hour: '2-digit', minute: '2-digit', second: '2-digit' } : { hour: '2-digit', minute: '2-digit' });
  const markers = alerts
    .filter((a) => a.source !== 'system')
    .map((a) => ({ a, t: Date.parse(a.raisedAt) }))
    .filter((m) => m.t >= fromMs && m.t <= toMs)
    .sort((x, y) => x.t - y.t);

  return (
    <div className="card health-chart">
      <div className="chart-head">
        <div className="chart-title">Health &amp; failure risk</div>
        <div className="bar-actions">
          {controls}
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
            disabled={!points.length}
            onClick={() =>
              downloadCsv(filename, [{ key: 'ts', label: 'timestamp' }, { key: 'health', label: 'health %' }, { key: 'risk', label: 'failure risk %' }], points as never)
            }
            aria-label="Download CSV"
          />
        </div>
      </div>
      <div className="legend legend-row" aria-label="Legend">
          <span><i className="lg-line" style={{ background: 'var(--series-1)' }} /> Health %</span>
          <span><i className="lg-area" /> Failure risk %</span>
          <span><i className="lg-marker solid" /> AI alert</span>
          <span><i className="lg-marker dashed" /> Plant-limit alert</span>
      </div>
      <div className="health-chart-body">
        {view === 'table' && data.length > 0 ? (
          <div className="table-wrap table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th className="num">Health %</th>
                  <th className="num">Failure risk %</th>
                </tr>
              </thead>
              <tbody>
                {[...points].reverse().slice(0, 500).map((p) => (
                  <tr key={p.ts}>
                    <td className="nowrap">{fmtDateTime.format(new Date(p.ts))}</td>
                    <td className="num">{p.health == null ? '—' : p.health.toFixed(1)}</td>
                    <td className="num">{p.risk == null ? '—' : p.risk.toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : data.length === 0 ? (
          <div className="empty muted">
            {untrained
              ? 'No health scores yet: this machine has no model. It is collecting normal data; train the model in Settings.'
              : 'No health scores in this range yet. Is the scoring service running?'}
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={data} margin={{ top: 28, right: 16, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="var(--grid)" vertical={false} />
              <XAxis
                dataKey="t"
                type="number"
                scale="time"
                domain={[fromMs, toMs]}
                tickFormatter={(t: number) => fmt.format(t)}
                minTickGap={60}
                stroke="var(--axis)"
                tick={{ fill: 'var(--muted)', fontSize: 11 }}
                tickLine={false}
              />
              <YAxis domain={[0, 100]} ticks={[0, 20, 40, 60, 80, 100]} width={36} stroke="var(--axis)" tick={{ fill: 'var(--muted)', fontSize: 11 }} tickLine={false} axisLine={false} unit="%" />
              <ReferenceLine y={80} stroke="var(--axis)" strokeDasharray="4 4" label={{ value: '80 %', position: 'insideBottomLeft', fill: 'var(--text-2)', fontSize: 10 }} />
              <ReferenceLine y={40} stroke="var(--axis)" strokeDasharray="4 4" label={{ value: '40 %', position: 'insideBottomLeft', fill: 'var(--text-2)', fontSize: 10 }} />
              <Area type="monotone" dataKey="risk" name="Failure risk" stroke="var(--series-2)" strokeWidth={1.5} fill="var(--series-2)" fillOpacity={0.14} isAnimationActive={false} connectNulls={false} dot={false} activeDot={{ r: 4, stroke: 'var(--surface)', strokeWidth: 2 }} />
              <Line type="monotone" dataKey="health" name="Health" stroke="var(--series-1)" strokeWidth={2} dot={false} isAnimationActive={false} connectNulls={false} activeDot={{ r: 4, stroke: 'var(--surface)', strokeWidth: 2 }} />
              {markers.map(({ a, t }, i) => (
                <ReferenceLine
                  key={a.id}
                  x={t}
                  stroke={a.severity === 'critical' ? 'var(--critical)' : 'var(--text-2)'}
                  strokeWidth={1.5}
                  strokeDasharray={a.source === 'threshold' ? '5 4' : undefined}
                  ifOverflow="hidden"
                  label={{ value: ruleLabel(a.ruleId), position: 'top', fill: 'var(--text-2)', fontSize: 10, dy: -(i % 2) * 12 + 0 }}
                />
              ))}
              <Tooltip
                isAnimationActive={false}
                cursor={{ stroke: 'var(--axis)', strokeWidth: 1 }}
                contentStyle={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)', fontSize: 12 }}
                labelFormatter={(t: number) => fmt.format(t)}
                formatter={(v: number, name: string) => [`${v == null ? '—' : v.toFixed(1)} %`, name]}
              />
            </ComposedChart>
          </ResponsiveContainer>
        )}
      </div>
    </div>
  );
}
