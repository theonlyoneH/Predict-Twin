import { useEffect, useState } from 'react';
import { api } from '../../api';
import { IconChart, IconDownload, IconTable } from '../../components/icons';
import { SensorChart } from '../../components/SensorChart';
import { StatCard } from '../../components/StatCard';
import { Button, Segmented } from '../../components/ui';
import { RANGES, useLimits, type Range } from '../../hooks/useData';
import type { useWebSocket } from '../../hooks/useWebSocket';
import { SENSORS, type LiveReading } from '../../types';
import { downloadCsv, fmtDateTime } from '../../util';
import { SENSOR_COLORS } from '../MachinePage';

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
  return range === 'live' ? liveRows : (rows ?? []);
}

export function SensorsTab({ machineId, name, live }: { machineId: number; name: string; live: ReturnType<typeof useWebSocket> }) {
  const [range, setRange] = useState<Range>('live');
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const limits = useLimits()?.sensors;
  const rows = useReadings(machineId, range, live.readings);
  const latest = live.readings.at(-1);

  const exportCsv = () =>
    downloadCsv(
      `${name}-sensors-${range}.csv`,
      [{ key: 'ts', label: 'timestamp' }, ...SENSORS.map((s) => ({ key: s.key, label: `${s.label} (${s.unit})` })), { key: 'quality', label: 'quality' }],
      rows as unknown as Record<string, unknown>[],
    );

  return (
    <div className="stack-lg">
      <section className="stats" aria-label="Current sensor values">
        {SENSORS.map((s, i) => (
          <StatCard key={s.key} meta={s} limit={limits?.[s.key]} value={latest?.[s.key]} color={SENSOR_COLORS[i]} />
        ))}
      </section>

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
          {SENSORS.map((s, i) => (
            <SensorChart key={s.key} meta={s} limit={limits?.[s.key]} data={rows} color={SENSOR_COLORS[i]} />
          ))}
        </div>
      ) : (
        <div className="card table-card">
          <div className="table-wrap table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Time</th>
                  {SENSORS.map((s) => (
                    <th key={s.key} className="num">
                      {s.label} ({s.unit})
                    </th>
                  ))}
                  <th>Quality</th>
                </tr>
              </thead>
              <tbody>
                {[...rows].reverse().slice(0, 500).map((r) => (
                  <tr key={r.ts}>
                    <td className="nowrap">{fmtDateTime.format(new Date(r.ts))}</td>
                    {SENSORS.map((s) => (
                      <td key={s.key} className="num">
                        {r[s.key] == null ? '—' : (r[s.key] as number).toFixed(s.digits)}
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
