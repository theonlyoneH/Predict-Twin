import { useState } from 'react';
import { AlertsTable } from '../../components/Alerts';
import { Segmented } from '../../components/ui';
import { useAlerts } from '../../hooks/useData';
import type { AlertStatus } from '../../types';

const FILTERS: Record<string, { label: string; statuses: AlertStatus[] }> = {
  open: { label: 'Open', statuses: ['active', 'acknowledged'] },
  resolved: { label: 'Resolved', statuses: ['resolved'] },
  all: { label: 'All', statuses: ['active', 'acknowledged', 'resolved'] },
};

export function AlertsTab({ machineId, name }: { machineId: number; name: string }) {
  const [filter, setFilter] = useState<keyof typeof FILTERS>('open');
  const { alerts } = useAlerts(FILTERS[filter].statuses, machineId, 500);
  return (
    <section className="card">
      <div className="section-bar">
        <h2 className="section-title">Alerts on {name}</h2>
        <Segmented
          label="Alert status"
          value={filter}
          onChange={setFilter}
          options={Object.entries(FILTERS).map(([k, v]) => ({ value: k, label: v.label }))}
        />
      </div>
      <AlertsTable
        alerts={alerts}
        names={{ [machineId]: name }}
        showMachine={false}
        selectable
        filename={`${name}-alerts-${filter}.csv`}
        emptyTitle={filter === 'open' ? undefined : 'Nothing to show'}
        emptyText={filter === 'open' ? 'No open alerts. This machine is running without warnings.' : 'No alerts.'}
      />
    </section>
  );
}
