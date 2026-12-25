import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { subscribe } from '../live';
import { useExitList } from '../motion';
import type { Alert, AlertSeverity } from '../types';
import { downloadCsv, fmtDateTime } from '../util';
import { ruleLabel } from './HealthChart';
import { IconCheck, IconDownload, IconX } from './icons';
import { Button, EmptyState, Skeleton, useConfirm } from './ui';

export const SEVERITY: Record<AlertSeverity, { icon: string; label: string }> = {
  info: { icon: 'ℹ', label: 'Info' },
  warning: { icon: '▲', label: 'Warning' },
  critical: { icon: '✕', label: 'Critical' },
};
const SOURCE: Record<Alert['source'], string> = { ai: 'AI model', threshold: 'Plant limit', system: 'System' };

export function SeverityBadge({ severity }: { severity: AlertSeverity }) {
  const s = SEVERITY[severity];
  return (
    <span className={`badge sev-${severity}`}>
      {s.icon} {s.label}
    </span>
  );
}

function statusText(a: Alert): string {
  if (a.status === 'resolved') return `Resolved${a.resolvedReason ? ` · ${a.resolvedReason}` : ''}`;
  if (a.status === 'acknowledged') return `Acknowledged${a.acknowledgedBy ? ` · ${a.acknowledgedBy}` : ''}`;
  return 'Active';
}

const NO_ALERTS: Alert[] = [];
const alertId = (a: Alert) => a.id;

interface TableProps {
  alerts: Alert[] | null;
  names: Record<number, string>;
  showMachine?: boolean;
  emptyTitle?: string;
  emptyText?: string;
  selectable?: boolean;
  filename?: string;
}

export function AlertsTable({ alerts, names, showMachine = true, emptyTitle = 'All clear', emptyText = 'No alerts.', selectable = false, filename }: TableProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const confirm = useConfirm();
  const rows = useExitList(alerts ?? NO_ALERTS, alertId, 180);

  // Drop selections that are no longer listed.
  useEffect(() => {
    if (!alerts) return;
    setSelected((s) => new Set([...s].filter((id) => alerts.some((a) => a.id === id))));
  }, [alerts]);

  const act = async (ids: number[], fn: (id: number) => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    const results = await Promise.allSettled(ids.map(fn));
    const failed = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    if (failed.length) setError(`${failed.length} of ${ids.length} failed: ${(failed[0].reason as Error).message}`);
    setSelected(new Set());
    setBusy(false);
  };

  if (!alerts) {
    return (
      <div className="stack">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} height={40} />
        ))}
      </div>
    );
  }
  if (!rows.length) return <EmptyState icon={<IconCheck size={28} />} title={emptyTitle}>{emptyText}</EmptyState>;

  const actionable = alerts.filter((a) => a.status !== 'resolved');
  const sel = alerts.filter((a) => selected.has(a.id));
  const selAck = sel.filter((a) => a.status === 'active');
  const selOpen = sel.filter((a) => a.status !== 'resolved');
  const allChecked = actionable.length > 0 && actionable.every((a) => selected.has(a.id));
  const toggle = (id: number) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const exportCsv = () =>
    downloadCsv(
      filename ?? 'alerts.csv',
      [
        { key: 'raisedAt', label: 'raised' },
        { key: 'machine', label: 'machine' },
        { key: 'ruleId', label: 'rule' },
        { key: 'severity', label: 'severity' },
        { key: 'source', label: 'source' },
        { key: 'message', label: 'message' },
        { key: 'value', label: 'value' },
        { key: 'threshold', label: 'threshold' },
        { key: 'status', label: 'status' },
        { key: 'resolvedAt', label: 'resolved' },
        { key: 'resolvedReason', label: 'resolved reason' },
      ],
      alerts.map((a) => ({ ...a, machine: names[a.machineId] ?? a.machineId })),
    );

  return (
    <div className="stack">
      <div className="table-actions operator-only">
        {selectable && sel.length > 0 ? (
          <>
            <span className="muted small">{sel.length} selected</span>
            <Button size="sm" disabled={busy || !selAck.length} onClick={() => act(selAck.map((a) => a.id), (id) => api.ack(id))}>
              Acknowledge {selAck.length || ''}
            </Button>
            <Button
              size="sm"
              disabled={busy || !selOpen.length}
              onClick={async () => {
                if (
                  await confirm({
                    title: `Resolve ${selOpen.length} alert${selOpen.length === 1 ? '' : 's'}?`,
                    body: 'Resolving closes the alert even if the condition is still present. It will be raised again if the condition persists.',
                    confirmLabel: 'Resolve',
                  })
                )
                  void act(selOpen.map((a) => a.id), (id) => api.resolve(id));
              }}
            >
              Resolve {selOpen.length || ''}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
              Clear
            </Button>
          </>
        ) : (
          <span className="muted small">
            {alerts.length} alert{alerts.length === 1 ? '' : 's'}
          </span>
        )}
        <span className="spacer" />
        <Button size="sm" variant="ghost" icon={<IconDownload size={16} />} onClick={exportCsv}>
          Export CSV
        </Button>
      </div>
      {error && <div className="banner banner-error">✕ {error}</div>}
      <div className="table-wrap">
        <table className="data-table alerts-table">
          <thead>
            <tr>
              {selectable && (
                <th className="check">
                  <input
                    type="checkbox"
                    aria-label="Select all open alerts"
                    checked={allChecked}
                    disabled={!actionable.length}
                    onChange={() => setSelected(allChecked ? new Set() : new Set(actionable.map((a) => a.id)))}
                  />
                </th>
              )}
              <th>Raised</th>
              {showMachine && <th>Machine</th>}
              <th>Alert</th>
              <th>Severity</th>
              <th>Source</th>
              <th className="num">Value / limit</th>
              <th>Status</th>
              <th>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ item: a, leaving }) => (
              <tr
                key={a.id}
                className={`st-${a.status} row-${a.severity} ${selected.has(a.id) ? 'is-selected' : ''} ${leaving ? 'is-leaving' : ''}`}
                aria-hidden={leaving || undefined}
              >
                {selectable && (
                  <td className="check c-check">
                    <input
                      type="checkbox"
                      aria-label={`Select ${ruleLabel(a.ruleId)} raised ${fmtDateTime.format(new Date(a.raisedAt))}`}
                      disabled={a.status === 'resolved'}
                      checked={selected.has(a.id)}
                      onChange={() => toggle(a.id)}
                    />
                  </td>
                )}
                <td className="nowrap c-raised">{fmtDateTime.format(new Date(a.raisedAt))}</td>
                {showMachine && (
                  <td className="c-machine">
                    <Link to={`/machines/${a.machineId}`}>{names[a.machineId] ?? `#${a.machineId}`}</Link>
                  </td>
                )}
                <td className="c-alert">
                  <div className="cell-title">{ruleLabel(a.ruleId)}</div>
                  <div className="muted small">{a.message}</div>
                </td>
                <td className="c-sev">
                  <SeverityBadge severity={a.severity} />
                </td>
                <td className="nowrap c-source">{SOURCE[a.source]}</td>
                <td className="num nowrap c-value">
                  {a.value == null ? '—' : a.value.toFixed(1)} / {a.threshold == null ? '—' : a.threshold}
                </td>
                <td className="c-status">
                  <span key={a.status} className="alert-status">
                    <i aria-hidden /> {statusText(a)}
                  </span>
                </td>
                <td className="c-actions">
                  <div className="row-actions operator-only">
                    {a.status === 'active' && (
                      <Button size="sm" disabled={busy} onClick={() => act([a.id], (id) => api.ack(id))}>
                        Acknowledge
                      </Button>
                    )}
                    {a.status !== 'resolved' && (
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => act([a.id], (id) => api.resolve(id))}>
                        Resolve
                      </Button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---- toasts ------------------------------------------------------------------------

const MAX_VISIBLE = 3;

/**
 * A toast for every raised alert. Critical ones stay until dismissed; warnings hide
 * after 8 s (paused while hovered). Beyond three, the rest collapse into one "+N more".
 */
export function ToastHost({ names, children }: { names: Record<number, string>; children?: ReactNode }) {
  const [toasts, setToasts] = useState<Alert[]>([]);
  const timers = useRef(new Map<number, number>());
  const hovering = useRef(false);

  const dismiss = useCallback((id: number) => {
    setToasts((t) => t.filter((x) => x.id !== id));
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
  }, []);

  const arm = useCallback(
    (a: Alert, ms = 8000) => {
      if (a.severity === 'critical') return;
      window.clearTimeout(timers.current.get(a.id));
      timers.current.set(
        a.id,
        window.setTimeout(() => {
          if (!hovering.current) dismiss(a.id);
          else arm(a, 2000);
        }, ms),
      );
    },
    [dismiss],
  );

  useEffect(
    () =>
      subscribe((msg) => {
        if (msg.type !== 'alert') return;
        if (msg.event === 'resolved' || msg.event === 'acknowledged') {
          dismiss(msg.alert.id);
          return;
        }
        setToasts((t) => [msg.alert, ...t.filter((x) => x.id !== msg.alert.id)].slice(0, 20));
        arm(msg.alert);
      }),
    [arm, dismiss],
  );

  const visible = useMemo(() => toasts.slice(0, MAX_VISIBLE), [toasts]);
  const slots = useExitList(visible, alertId, 180);
  const hidden = toasts.length - visible.length;

  return (
    <>
      {children}
      <div
        className="toasts"
        aria-live="polite"
        onMouseEnter={() => (hovering.current = true)}
        onMouseLeave={() => (hovering.current = false)}
      >
        {slots.map(({ item: alert, leaving }) => (
          <div key={alert.id} className={`toast-slot ${leaving ? 'is-leaving' : ''}`} aria-hidden={leaving || undefined}>
          <div className={`toast sev-${alert.severity}`} role={alert.severity === 'critical' ? 'alert' : 'status'}>
            <div className="toast-body">
              <div className="toast-title">
                {SEVERITY[alert.severity].icon} {names[alert.machineId] ?? `Machine ${alert.machineId}`} · {ruleLabel(alert.ruleId)}
              </div>
              <div className="toast-text">{alert.message}</div>
              <div className="toast-actions">
                <Link className="btn btn-secondary btn-sm" to={`/machines/${alert.machineId}`} onClick={() => dismiss(alert.id)}>
                  View machine
                </Link>
                <button
                  className="btn btn-ghost btn-sm operator-only"
                  onClick={() => {
                    void api.ack(alert.id).catch(() => undefined);
                    dismiss(alert.id);
                  }}
                >
                  Acknowledge
                </button>
              </div>
            </div>
            <button className="toast-x" aria-label="Dismiss" onClick={() => dismiss(alert.id)}>
              <IconX size={16} />
            </button>
          </div>
          </div>
        ))}
        {hidden > 0 && (
          <div className="toast toast-more">
            <span>
              +{hidden} more alert{hidden === 1 ? '' : 's'}
            </span>
            <Link className="btn btn-secondary btn-sm" to="/alerts" onClick={() => setToasts([])}>
              View all
            </Link>
            <button className="btn btn-ghost btn-sm" onClick={() => setToasts([])}>
              Dismiss all
            </button>
          </div>
        )}
      </div>
    </>
  );
}
