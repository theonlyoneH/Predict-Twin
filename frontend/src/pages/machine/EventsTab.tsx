import { useState } from 'react';
import { IconBell, IconCheck, IconRefresh, IconSettings, IconWarning, IconWifiOff } from '../../components/icons';
import { EmptyState, Segmented, Skeleton } from '../../components/ui';
import { useEvents } from '../../hooks/useData';
import type { TimelineEvent } from '../../types';
import { fmtTime } from '../../util';
import { ruleLabel } from '../../components/HealthChart';

/** Friendly wording for alert follow-up events (the backend titles use rule ids). */
function title(e: TimelineEvent): string {
  const rule = typeof e.detail?.ruleId === 'string' ? ruleLabel(e.detail.ruleId) : null;
  if (rule && e.kind === 'alert_resolved') return `${rule} resolved${e.detail?.reason ? ` (${String(e.detail.reason)})` : ''}`;
  if (rule && e.kind === 'alert_acknowledged') return `${rule} acknowledged`;
  return e.title;
}

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

function icon(e: TimelineEvent) {
  switch (e.kind) {
    case 'alert_raised':
      return e.severity === 'critical' ? <IconWarning /> : <IconBell />;
    case 'alert_acknowledged':
    case 'alert_resolved':
      return <IconCheck />;
    case 'reset':
      return <IconRefresh />;
    case 'connection_lost':
      return <IconWifiOff />;
    default:
      return <IconSettings />;
  }
}

function tone(e: TimelineEvent): string {
  if (e.kind === 'alert_raised') return e.severity === 'critical' ? 'critical' : 'warning';
  if (e.kind === 'connection_lost') return 'critical';
  if (e.kind === 'alert_resolved' || e.kind === 'reset' || e.kind === 'connection_restored') return 'good';
  return 'neutral';
}

/** Vertical timeline, newest first, grouped by day. */
export function EventList({ events, compact = false }: { events: TimelineEvent[] | null; compact?: boolean }) {
  if (!events) {
    return (
      <div className="stack">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} height={34} />
        ))}
      </div>
    );
  }
  if (!events.length) {
    return <div className="muted small">Nothing has happened on this machine yet.</div>;
  }
  const groups: { day: string; items: TimelineEvent[] }[] = [];
  for (const e of events) {
    const day = dayFmt.format(new Date(e.ts));
    if (!groups.length || groups[groups.length - 1].day !== day) groups.push({ day, items: [] });
    groups[groups.length - 1].items.push(e);
  }
  return (
    <div className={`timeline ${compact ? 'is-compact' : ''}`}>
      {groups.map((g) => (
        <div key={g.day}>
          {!compact && <div className="timeline-day">{g.day}</div>}
          <ol>
            {g.items.map((e, i) => (
              <li key={`${e.ts}-${e.kind}-${i}`} className={`tl-item tone-${tone(e)}`}>
                <span className="tl-icon" aria-hidden>
                  {icon(e)}
                </span>
                <span className="tl-time">{fmtTime.format(new Date(e.ts))}</span>
                <span className="tl-title">{title(e)}</span>
              </li>
            ))}
          </ol>
        </div>
      ))}
    </div>
  );
}

type Filter = 'all' | 'alerts' | 'operations';

export function EventsTab({ machineId }: { machineId: number }) {
  const events = useEvents(machineId, 300);
  const [filter, setFilter] = useState<Filter>('all');
  const shown = events?.filter((e) =>
    filter === 'all' ? true : filter === 'alerts' ? e.kind.startsWith('alert_') : !e.kind.startsWith('alert_'),
  );
  return (
    <section className="card">
      <div className="section-bar">
        <h2 className="section-title">Timeline</h2>
        <Segmented
          label="Filter events"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All' },
            { value: 'alerts', label: 'Alerts' },
            { value: 'operations', label: 'Operations' },
          ]}
        />
      </div>
      {shown && shown.length === 0 && events && events.length > 0 ? (
        <EmptyState title="No events of this kind" />
      ) : (
        <EventList events={shown ?? null} />
      )}
    </section>
  );
}
