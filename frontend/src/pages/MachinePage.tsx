import { Link, Navigate, NavLink, useParams } from 'react-router-dom';
import { MachineSwitcher, PageHeader } from '../components/Shell';
import { EmptyState } from '../components/ui';
import { useAlerts, useFleet, useMachineConfig } from '../hooks/useData';
import { useWebSocket } from '../hooks/useWebSocket';
import { AlertsTab } from './machine/AlertsTab';
import { EventsTab } from './machine/EventsTab';
import { OverviewTab } from './machine/OverviewTab';
import { SensorsTab } from './machine/SensorsTab';
import { SettingsTab } from './machine/SettingsTab';

// Categorical slots in fixed order: a machine's n-th analog sensor always gets slot n (8 slots).
export const SENSOR_COLORS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)'];
export const sensorColor = (i: number) => `var(--series-${(i % 8) + 1})`;

export const PROFILE_LABEL: Record<string, string> = {
  pump: 'Pump',
  'raspberry-pi-4b': 'Raspberry Pi 4B',
  'ifm-al1342': 'ifm AL1342 (Modbus TCP)',
  'ifm-iotcore': 'ifm IO-Link master (IoT Core)',
  custom: 'Custom machine',
};

export const MODE_BADGE: Record<string, { cls: string; icon: string; label: string }> = {
  normal: { cls: 'good', icon: '✓', label: 'Normal' },
  degrading: { cls: 'warning', icon: '▲', label: 'Degrading' },
  failed: { cls: 'critical', icon: '✕', label: 'Failed' },
};

/** "≈ 41 days" style duration. */
export function formatDuration(s: number): string {
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  if (s < 2 * 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} days`;
}

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'sensors', label: 'Sensors' },
  { key: 'alerts', label: 'Alerts' },
  { key: 'events', label: 'Events' },
  { key: 'settings', label: 'Settings' },
] as const;
type Tab = (typeof TABS)[number]['key'];

export function MachinePage() {
  const params = useParams();
  const machineId = Number(params.id);
  const tab = (params.tab ?? 'overview') as Tab;
  const { machines } = useFleet();
  const live = useWebSocket(machineId);
  const { alerts: open } = useAlerts(['active', 'acknowledged'], machineId);
  const { status, socketOpen } = live;
  const { config, reload: reloadConfig } = useMachineConfig(machineId);

  const known = machines?.find((m) => m.id === machineId);
  if (!Number.isInteger(machineId) || machineId <= 0 || (machines && !known)) {
    return (
      <EmptyState title="Machine not found" action={<Link to="/" className="btn btn-primary btn-md">Back to the fleet</Link>}>
        There is no machine with id {params.id}.
      </EmptyState>
    );
  }
  if (!TABS.some((t) => t.key === tab)) return <Navigate to={`/machines/${machineId}`} replace />;

  const name = status?.name ?? known?.name ?? `Machine ${machineId}`;
  const isLive = socketOpen && !!status?.connected && status.available;
  const mode = status?.mode ? MODE_BADGE[status.mode] : undefined;
  const tabLabel = TABS.find((t) => t.key === tab)!.label;
  const openCount = open?.length ?? 0;
  const anyCritical = open?.some((a) => a.severity === 'critical') ?? false;

  return (
    <>
      <PageHeader
        back="/"
        crumbs={[{ label: 'Fleet', to: '/' }, { label: name, to: tab === 'overview' ? undefined : `/machines/${machineId}` }, ...(tab === 'overview' ? [] : [{ label: tabLabel }])]}
        title={name}
        subtitle={[known?.location, PROFILE_LABEL[config?.profile ?? known?.profile ?? ''], config?.simulated ? 'simulated' : null].filter(Boolean).join(' · ') || undefined}
        titleSlot={
          <div className="badges">
            <span className={`badge ${isLive ? 'good' : 'critical'}`}>
              {isLive ? '● Live' : '✕ ' + (!socketOpen ? 'Backend offline' : status && !status.available ? 'Unavailable' : 'OPC UA offline')}
            </span>
            {mode && (
              <span className={`badge ${mode.cls}`}>
                {mode.icon} {mode.label}
              </span>
            )}
            {status?.scorer === 'down' && <span className="badge critical">✕ Scoring unavailable</span>}
          </div>
        }
        actions={<MachineSwitcher currentId={machineId} tab={tab} />}
      />

      <nav className="tabs" aria-label="Machine sections">
        {TABS.map((t) => (
          <NavLink key={t.key} to={`/machines/${machineId}${t.key === 'overview' ? '' : `/${t.key}`}`} end className={({ isActive }) => `tab ${isActive || (t.key === tab) ? 'is-active' : ''}`}>
            {t.label}
            {t.key === 'alerts' && openCount > 0 && <span className={`count ${anyCritical ? 'count-critical' : 'count-warning'}`}>{openCount}</span>}
          </NavLink>
        ))}
      </nav>

      <div className="tab-panel">
        {tab === 'overview' && <OverviewTab machineId={machineId} live={live} config={config} />}
        {tab === 'sensors' && <SensorsTab machineId={machineId} name={name} live={live} config={config} />}
        {tab === 'alerts' && <AlertsTab machineId={machineId} name={name} />}
        {tab === 'events' && <EventsTab machineId={machineId} />}
        {tab === 'settings' && <SettingsTab machineId={machineId} live={live} config={config} reloadConfig={reloadConfig} />}
      </div>
    </>
  );
}
