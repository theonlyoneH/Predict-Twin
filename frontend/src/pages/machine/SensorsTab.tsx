import { useEffect, useState } from 'react';
import { api } from '../../api';
import { IconChart, IconDownload, IconTable } from '../../components/icons';
import { SensorChart } from '../../components/SensorChart';
import { StatCard } from '../../components/StatCard';
import { Button, EmptyState, Segmented, Skeleton } from '../../components/ui';
import { RANGES, type Range } from '../../hooks/useData';
import type { useWebSocket } from '../../hooks/useWebSocket';
import { sensorLimit, type LiveReading, type MachineConfig } from '../../types';
import { downloadCsv, fmtDateTime } from '../../util';
import { sensorColor } from '../MachinePage';

const NO_ROWS: LiveReading[] = [];

/** Live: the socket buffer. Longer ranges: server-side buckets, refreshed every 15 s. */
function useReadings(machineId: number, range: Range, liveRows: LiveReading[]) {
  const [rows, setRows] = useState<LiveReading[] | null>(null);
  useEffect(() => {
    if (range === 'live') return;
    let alive = true;
    setRows(null);
    const load = () =>
      api
        .readings(machineId, new Date(Date.now() - RANGES[range].ms), 5000, RANGES[range].bucket)
        .then((r) => alive && setRows(r))
        .catch(() => alive && setRows([]));
    load();
    const t = window.setInterval(load, 15_000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [machineId, range]);
  return range === 'live' ? liveRows : (rows ?? NO_ROWS);
}

const fmt = (v: number | null | undefined, digits: number) => (v == null ? '—' : v.toFixed(digits));

export function SensorsTab({
  machineId,
  name,
  live,
  config,
}: {
  machineId: number;
  name: string;
  live: ReturnType<typeof useWebSocket>;
  config: MachineConfig | null;
}) {
  const [range, setRange] = useState<Range>('live');
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const rows = useReadings(machineId, range, live.readings);
  const latest = live.readings.at(-1);

  if (!config) return <Skeleton height={300} />;
  const sensors = [...config.sensors].sort((a, b) => a.sort - b.sort);
  if (!sensors.length) return <EmptyState title="No sensors configured">Add sensors in the Settings tab.</EmptyState>;
  const analog = sensors.filter((s) => s.kind !== 'flag');
  const flags = sensors.filter((s) => s.kind === 'flag');

  const exportCsv = () =>
    downloadCsv(
      `${name}-sensors-${range}.csv`,
      [{ key: 'ts', label: 'timestamp' }, ...sensors.map((s) => ({ key: s.key, label: `${s.label}${s.unit ? ` (${s.unit})` : ''}` })), { key: 'quality', label: 'quality' }],
      rows.map((r) => ({ ts: r.ts, quality: r.quality, ...r.values })),
    );

  return (
    <div className="stack-lg">
      <section className="stats" aria-label="Current sensor values">
        {analog.map((s, i) => (
          <StatCard key={s.key} meta={s} limit={sensorLimit(s)} value={latest?.values?.[s.key]} color={sensorColor(i)} />
        ))}
      </section>

      {flags.length > 0 && (
        <section className="card flags" aria-label="Device status flags">
          <div className="section-title">Device flags</div>
          <div className="flag-list">
            {flags.map((s) => {
              const v = latest?.values?.[s.key];
              const on = v != null && v >= 0.5;
              return (
                <span key={s.key} className={`badge ${v == null ? '' : on ? 'critical' : 'good'}`}>
                  {v == null ? '—' : on ? '✕' : '✓'} {s.label}
                  {v != null && <span className="muted">{on ? ' · set' : ' · ok'}</span>}
                </span>
              );
            })}
          </div>
        </section>
      )}

      <div className="section-bar">
        <Segmented
          label="Time range"
          value={range}
          onChange={setRange}
          options={(Object.keys(RANGES) as Range[]).map((r) => ({ value: r, label: RANGES[r].label }))}
        />
        <div className="bar-actions">
          <Segmented
            label="View"
            value={view}
            onChange={setView}
            options={[
              { value: 'chart', label: <IconChart />, title: 'Charts' },
              { value: 'table', label: <IconTable />, title: 'Table' },
            ]}
          />
          <Button icon={<IconDownload />} onClick={exportCsv} disabled={!rows.length}>
            CSV
          </Button>
        </div>
      </div>
      {range !== 'live' && <div className="muted small">Averaged into {RANGES[range].bucket} buckets.</div>}

      {view === 'chart' ? (
        <div className="charts">
          {sensors.map((s) => (
            <SensorChart key={s.key} meta={s} limit={sensorLimit(s)} data={rows} span={range === 'live' ? undefined : RANGES[range].label} color={sensorColor(analog.indexOf(s) >= 0 ? analog.indexOf(s) : 7)} />
          ))}
        </div>
      ) : (
        <div className="card table-card">
          <div className="table-wrap table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Time</th>
                  {sensors.map((s) => (
                    <th key={s.key} className="num">
                      {s.label}
                      {s.unit && ` (${s.unit})`}
                    </th>
                  ))}
                  <th>Quality</th>
                </tr>
              </thead>
              <tbody>
                {[...rows].reverse().slice(0, 500).map((r) => (
                  <tr key={r.ts}>
                    <td className="nowrap">{fmtDateTime.format(new Date(r.ts))}</td>
                    {sensors.map((s) => (
                      <td key={s.key} className="num">
                        {fmt(r.values?.[s.key], s.digits)}
                      </td>
                    ))}
                    <td>{r.quality === 0 ? 'good' : r.quality === 1 ? 'uncertain' : 'bad'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > 500 && <div className="muted small table-note">Showing the newest 500 of {rows.length} rows. Export CSV for all.</div>}
        </div>
      )}
    </div>
  );
}
