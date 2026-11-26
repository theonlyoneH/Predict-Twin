import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { SEVERITY } from '../components/Alerts';
import { RadialGauge, Sparkline } from '../components/Gauges';
import { IconBell, IconGrid, IconList, IconSearch } from '../components/icons';
import { machineState, PageHeader, StatusDot } from '../components/Shell';
import { EmptyState, Segmented, Skeleton } from '../components/ui';
import { useAlerts, useFleet, type SparkPoint } from '../hooks/useData';
import type { FleetMachine } from '../types';
import { timeAgo } from '../util';
import { MODE_BADGE, PROFILE_LABEL } from './MachinePage';

type StatusFilter = 'all' | 'good' | 'warning' | 'critical' | 'offline';
type Sort = 'health' | 'name' | 'alerts';
type View = 'grid' | 'table';

/** Re-render every `ms` so relative times ("12 s ago") stay current. */
export function useNow(ms = 5000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

/** One-line explanation of a machine's state. */
export function reason(m: FleetMachine): string {
  if (!m.available) return 'Device not reachable';
  if (m.modelStatus === 'untrained') return 'Learning normal behaviour: train the model in Settings';
  const h = m.latestHealth;
  if (!h || h.healthPct == null) return 'Waiting for the first health score';
  if (m.mode === 'failed') return 'Machine has failed: replace the part';
  const c = h.contributions;
  if (h.healthPct >= 95 && !h.earlyWarning) return 'Running normally';
  if (c) {
    const [key, share] = Object.entries(c).sort((a, b) => b[1] - a[1])[0];
    const label = key === 'temp_excess' ? 'Temperature above expected' : (m.sensors.find((s) => s.key === key)?.label ?? key);
    return `${label} is driving ${Math.round(share * 100)} % of the anomaly`;
  }
  return h.earlyWarning ? 'AI early warning: sensors drifting together' : 'Health below normal';
}

const SORTERS: Record<Sort, (a: FleetMachine, b: FleetMachine) => number> = {
  health: (a, b) => key(a) - key(b),
  name: (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }),
  alerts: (a, b) => b.activeAlerts - a.activeAlerts || key(a) - key(b),
};
function key(m: FleetMachine): number {
  if (!m.available) return 1000;
  return m.latestHealth?.healthPct ?? 500;
}

export function FleetPage() {
  const { machines, sparks, error } = useFleet();
  const { alerts } = useAlerts();
  const nav = useNavigate();
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const status = (params.get('status') ?? 'all') as StatusFilter;
  const sort = (params.get('sort') ?? 'health') as Sort;
  const view = (params.get('view') ?? 'grid') as View;
  const set = (k: string, v: string, dflt: string) => {
    const p = new URLSearchParams(params);
    if (v === dflt || v === '') p.delete(k);
    else p.set(k, v);
    setParams(p, { replace: true });
  };

  const counts = { good: 0, warning: 0, critical: 0, offline: 0, unknown: 0 } as Record<string, number>;
  for (const m of machines ?? []) counts[machineState(m).cls]++;
  const openAlerts = alerts?.length ?? 0;
  const criticalAlerts = alerts?.filter((a) => a.severity === 'critical').length ?? 0;

  const shown = (machines ?? [])
    .filter((m) => status === 'all' || machineState(m).cls === status)
    .filter((m) => !q || `${m.name} ${m.location ?? ''}`.toLowerCase().includes(q.toLowerCase()))
    .sort(SORTERS[sort]);

  const tiles: { key: StatusFilter; label: string; value: number }[] = [
    { key: 'good', label: 'Healthy', value: counts.good },
    { key: 'warning', label: 'Degraded', value: counts.warning },
    { key: 'critical', label: 'Critical', value: counts.critical },
    { key: 'offline', label: 'Offline', value: counts.offline },
  ];

  return (
    <>
      <PageHeader
        title="Fleet"
        subtitle={machines ? `${machines.length} machines · scored live every 5 s` : 'Loading machines…'}
        actions={
          <div className="bar-actions">
          <Link to="/machines/new" className="btn btn-secondary btn-md">
            + Add machine
          </Link>
          <Segmented
            label="View"
            value={view}
            onChange={(v) => set('view', v, 'grid')}
            options={[
              { value: 'grid', label: <IconGrid />, title: 'Card view' },
              { value: 'table', label: <IconList />, title: 'Table view' },
            ]}
          />
          </div>
        }
      />

      {error && <div className="banner banner-error">✕ Could not load the fleet: {error}</div>}

      <section className="summary" aria-label="Fleet summary">
        {tiles.map((t) => (
          <button
            key={t.key}
            className={`summary-tile tile-${t.key} ${status === t.key ? 'is-on' : ''}`}
            aria-pressed={status === t.key}
            onClick={() => set('status', status === t.key ? 'all' : t.key, 'all')}
          >
            <span className="summary-label">
              <span className={`dot dot-${t.key}`} aria-hidden /> {t.label}
            </span>
            <span className="summary-value">{machines ? t.value : '–'}</span>
          </button>
        ))}
        <Link to="/alerts" className={`summary-tile tile-alerts ${criticalAlerts ? 'has-critical' : ''}`}>
          <span className="summary-label">
            <IconBell size={14} /> Open alerts
          </span>
          <span className="summary-value">
            {openAlerts}
            {criticalAlerts > 0 && <span className="summary-sub"> · {criticalAlerts} critical</span>}
          </span>
        </Link>
      </section>

      <div className="toolbar">
        <label className="search">
          <IconSearch size={16} />
          <input type="search" placeholder="Search machines" value={q} onChange={(e) => set('q', e.target.value, '')} aria-label="Search machines" />
        </label>
        <div className="chips" role="group" aria-label="Filter by status">
          {(['all', 'good', 'warning', 'critical', 'offline'] as StatusFilter[]).map((s) => (
            <button key={s} className={`chip ${status === s ? 'is-on' : ''}`} aria-pressed={status === s} onClick={() => set('status', s, 'all')}>
              {s === 'all' ? 'All' : s === 'good' ? 'Healthy' : s === 'warning' ? 'Degraded' : s === 'critical' ? 'Critical' : 'Offline'}
            </button>
          ))}
        </div>
        <label className="select-inline">
          <span>Sort</span>
          <select value={sort} onChange={(e) => set('sort', e.target.value, 'health')}>
            <option value="health">Worst health first</option>
            <option value="alerts">Most alerts first</option>
            <option value="name">Name</option>
          </select>
        </label>
      </div>

      {!machines ? (
        <section className="fleet-grid" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="card fleet-card">
              <Skeleton height={22} width="40%" />
              <div style={{ display: 'flex', gap: 16, alignItems: 'center' }}>
                <Skeleton height={96} width={96} radius={48} />
                <div style={{ flex: 1, display: 'grid', gap: 8 }}>
                  <Skeleton height={14} width="60%" />
                  <Skeleton height={26} width="40%" />
                </div>
              </div>
              <Skeleton height={40} />
            </div>
          ))}
        </section>
      ) : shown.length === 0 ? (
        <EmptyState
          title={machines.length ? 'No machines match these filters' : 'No machines yet'}
          action={
            machines.length ? (
              <button className="btn btn-secondary btn-md" onClick={() => setParams({}, { replace: true })}>
                Clear filters
              </button>
            ) : undefined
          }
        >
          {machines.length ? 'Try another status or search term.' : 'Enable machines in the database to see them here.'}
        </EmptyState>
      ) : view === 'grid' ? (
        <section className="fleet-grid">
          {shown.map((m) => (
            <FleetCard key={m.id} m={m} spark={sparks[m.id] ?? []} now={now} onOpen={() => nav(`/machines/${m.id}`)} />
          ))}
        </section>
      ) : (
        <FleetTable machines={shown} now={now} onOpen={(id) => nav(`/machines/${id}`)} />
      )}
    </>
  );
}

function FleetCard({ m, spark, now, onOpen }: { m: FleetMachine; spark: SparkPoint[]; now: number; onOpen: () => void }) {
  const st = machineState(m);
  const badge = m.mode ? MODE_BADGE[m.mode] : undefined;
  const h = m.latestHealth;
  return (
    <article className={`card fleet-card edge-${st.cls}`}>
      <button className="card-link" onClick={onOpen} aria-label={`Open ${m.name}`} />
      <div className="fleet-card-head">
        <div>
          <div className="fleet-name">{m.name}</div>
          <div className="muted small">
            {[m.location, PROFILE_LABEL[m.profile ?? ''] ?? m.profile].filter(Boolean).join(' · ') || '—'}
          </div>
        </div>
        <div className="badges">
          {!m.available ? (
            <span className="badge">Offline</span>
          ) : (
            badge && (
              <span className={`badge ${badge.cls}`}>
                {badge.icon} {badge.label}
              </span>
            )
          )}
          {m.activeAlerts > 0 && m.highestSeverity && (
            <span className={`badge sev-${m.highestSeverity}`}>
              {SEVERITY[m.highestSeverity].icon} {m.activeAlerts} alert{m.activeAlerts === 1 ? '' : 's'}
            </span>
          )}
        </div>
      </div>
      <div className="fleet-card-body">
        <RadialGauge value={m.available && m.modelStatus !== 'untrained' ? h?.healthPct : null} size={100} label={m.modelStatus === 'untrained' ? 'Learning' : 'Health'} />
        <dl className="fleet-kpis">
          <div>
            <dt>Failure risk</dt>
            <dd className="kpi-value-sm">
              {h?.failureRisk == null || !m.available ? '—' : Math.round(h.failureRisk)}
              <span className="kpi-unit">%</span>
            </dd>
          </div>
          <div>
            <dt>AI early warning</dt>
            <dd className="kpi-small">{h?.earlyWarning == null ? '—' : h.earlyWarning ? '▲ Active' : '✓ None'}</dd>
          </div>
        </dl>
      </div>
      <p className={`reason reason-${st.cls}`}>{reason(m)}</p>
      <div className="fleet-spark">
        <div className="spark-head">
          <span>Health, last 10 min</span>
          <span>Seen {timeAgo(m.latestReading?.ts, now)}</span>
        </div>
        <Sparkline points={spark} />
      </div>
    </article>
  );
}

function FleetTable({ machines, now, onOpen }: { machines: FleetMachine[]; now: number; onOpen: (id: number) => void }) {
  return (
    <div className="card table-card">
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Machine</th>
              <th>Status</th>
              <th className="num">Health</th>
              <th className="num">Risk</th>
              <th>AI warning</th>
              <th>Why</th>
              <th className="num">Alerts</th>
              <th>Last seen</th>
            </tr>
          </thead>
          <tbody>
            {machines.map((m) => {
              const st = machineState(m);
              const h = m.latestHealth;
              return (
                <tr key={m.id} className="row-link" onClick={() => onOpen(m.id)}>
                  <td>
                    <Link to={`/machines/${m.id}`} onClick={(e) => e.stopPropagation()}>
                      {m.name}
                    </Link>
                    <div className="muted small">{m.location}</div>
                  </td>
                  <td className="nowrap">
                    <StatusDot m={m} /> {st.label}
                  </td>
                  <td className="num">{m.available && h?.healthPct != null ? `${Math.round(h.healthPct)} %` : '—'}</td>
                  <td className="num">{m.available && h?.failureRisk != null ? `${Math.round(h.failureRisk)} %` : '—'}</td>
                  <td>{h?.earlyWarning ? '▲ Active' : h ? '✓ None' : '—'}</td>
                  <td className="muted">{reason(m)}</td>
                  <td className="num">{m.activeAlerts || '—'}</td>
                  <td className="nowrap muted">{timeAgo(m.latestReading?.ts, now)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
