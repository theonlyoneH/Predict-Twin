import { useState } from 'react';
import { AlertsTable } from '../components/Alerts';
import { useAlerts } from '../hooks/useData';
import type { AlertStatus } from '../types';

const FILTERS: { key: string; label: string; statuses: AlertStatus[] }[] = [
  { key: 'open', label: 'Open', statuses: ['active', 'acknowledged'] },
  { key: 'active', label: 'Active', statuses: ['active'] },
  { key: 'acknowledged', label: 'Acknowledged', statuses: ['acknowledged'] },
  { key: 'resolved', label: 'Resolved', statuses: ['resolved'] },
  { key: 'all', label: 'All', statuses: ['active', 'acknowledged', 'resolved'] },
];

export function AlertsPage({ names }: { names: Record<number, string> }) {
  const [filter, setFilter] = useState('open');
  const [machineId, setMachineId] = useState<number | undefined>(undefined);
  const f = FILTERS.find((x) => x.key === filter)!;
  const { alerts } = useAlerts(f.statuses, machineId, 500);

  return (
    <>
      <header className="header">
        <div>
          <h1>Alerts</h1>
          <div className="muted">{alerts ? `${alerts.length} shown` : 'Loading…'}</div>
        </div>
      </header>
      <div className="filter-row">
        <div className="range-row" role="group" aria-label="Status">
          {FILTERS.map((x) => (
            <button key={x.key} className={x.key === filter ? 'seg is-on' : 'seg'} aria-pressed={x.key === filter} onClick={() => setFilter(x.key)}>
              {x.label}
            </button>
          ))}
        </div>
        <label className="speed inline">
          <span>Machine</span>
          <select value={machineId ?? ''} onChange={(e) => setMachineId(e.target.value ? Number(e.target.value) : undefined)}>
            <option value="">All machines</option>
            {Object.entries(names).map(([id, n]) => (
              <option key={id} value={id}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>
      <section className="card">
        <AlertsTable alerts={alerts} names={names} emptyText="No alerts match this filter." />
      </section>
    </>
  );
}
