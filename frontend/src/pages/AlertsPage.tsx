import { useSearchParams } from 'react-router-dom';
import { AlertsTable } from '../components/Alerts';
import { PageHeader } from '../components/Shell';
import { Segmented } from '../components/ui';
import { useAlerts, useMachineNames } from '../hooks/useData';
import type { AlertStatus } from '../types';

const STATUS: Record<string, { label: string; statuses: AlertStatus[] }> = {
  open: { label: 'Open', statuses: ['active', 'acknowledged'] },
  active: { label: 'Active', statuses: ['active'] },
  acknowledged: { label: 'Acknowledged', statuses: ['acknowledged'] },
  resolved: { label: 'Resolved', statuses: ['resolved'] },
  all: { label: 'All', statuses: ['active', 'acknowledged', 'resolved'] },
};
const SINCE: Record<string, { label: string; ms?: number }> = {
  '1h': { label: 'Last hour', ms: 3600_000 },
  '24h': { label: 'Last 24 h', ms: 24 * 3600_000 },
  '7d': { label: 'Last 7 days', ms: 7 * 24 * 3600_000 },
  any: { label: 'Any time' },
};

/** Filters live in the URL, e.g. /alerts?status=open&machine=3&since=24h, so a link reproduces the view. */
export function AlertsPage() {
  const names = useMachineNames();
  const [params, setParams] = useSearchParams();
  const status = STATUS[params.get('status') ?? 'open'] ? (params.get('status') ?? 'open') : 'open';
  const since = SINCE[params.get('since') ?? 'any'] ? (params.get('since') ?? 'any') : 'any';
  const machineId = params.get('machine') ? Number(params.get('machine')) : undefined;
  const { alerts } = useAlerts(STATUS[status].statuses, machineId, 500, SINCE[since].ms);

  const set = (k: string, v: string | undefined, dflt: string) => {
    const p = new URLSearchParams(params);
    if (!v || v === dflt) p.delete(k);
    else p.set(k, v);
    setParams(p, { replace: true });
  };

  return (
    <>
      <PageHeader title="Alerts" subtitle={alerts ? `${alerts.length} shown` : 'Loading…'} />
      <div className="toolbar">
        <Segmented
          label="Status"
          value={status}
          onChange={(v) => set('status', v, 'open')}
          options={Object.entries(STATUS).map(([k, v]) => ({ value: k, label: v.label }))}
        />
        <label className="select-inline">
          <span>Machine</span>
          <select value={machineId ?? ''} onChange={(e) => set('machine', e.target.value || undefined, '')}>
            <option value="">All machines</option>
            {Object.entries(names).map(([id, n]) => (
              <option key={id} value={id}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label className="select-inline">
          <span>Raised</span>
          <select value={since} onChange={(e) => set('since', e.target.value, 'any')}>
            {Object.entries(SINCE).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <section className="card">
        <AlertsTable
          alerts={alerts}
          names={names}
          selectable
          filename={`alerts-${status}-${since}.csv`}
          emptyTitle={status === 'open' ? undefined : 'Nothing to show'}
          emptyText={status === 'open' ? 'No open alerts across the fleet.' : 'No alerts match these filters.'}
        />
      </section>
    </>
  );
}
