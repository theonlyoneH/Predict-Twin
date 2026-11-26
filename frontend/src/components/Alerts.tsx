import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { subscribe } from '../live';
import type { Alert, AlertSeverity } from '../types';
import { ruleLabel } from './HealthChart';

export const SEVERITY: Record<AlertSeverity, { icon: string; label: string }> = {
  info: { icon: 'ℹ', label: 'Info' },
  warning: { icon: '▲', label: 'Warning' },
  critical: { icon: '✕', label: 'Critical' },
};
const SOURCE: Record<Alert['source'], string> = { ai: 'AI', threshold: 'Plant limit', system: 'System' };

const timeFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function SeverityBadge({ severity }: { severity: AlertSeverity }) {
  const s = SEVERITY[severity];
  return (
    <span className={`badge sev-${severity}`}>
      {s.icon} {s.label}
    </span>
  );
}

interface TableProps {
  alerts: Alert[] | null;
  names: Record<number, string>;
  showMachine?: boolean;
  emptyText?: string;
}

export function AlertsTable({ alerts, names, showMachine = true, emptyText = 'No alerts.' }: TableProps) {
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const act = async (id: number, fn: () => Promise<unknown>) => {
    setBusy(id);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  if (!alerts) return <div className="muted small">Loading alerts…</div>;
  if (!alerts.length) return <div className="muted small">{emptyText}</div>;
  return (
    <>
      {error && <div className="error">✕ {error}</div>}
      <div className="table-wrap">
        <table className="alerts-table">
          <thead>
            <tr>
              <th>Raised</th>
              {showMachine && <th>Machine</th>}
              <th>Rule</th>
              <th>Severity</th>
              <th>Source</th>
              <th className="num">Value / limit</th>
              <th>Status</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {alerts.map((a) => (
              <tr key={a.id} className={`st-${a.status}`}>
                <td className="nowrap">{timeFmt.format(new Date(a.raisedAt))}</td>
                {showMachine && (
                  <td>
                    <Link to={`/machines/${a.machineId}`}>{names[a.machineId] ?? `#${a.machineId}`}</Link>
                  </td>
                )}
                <td title={a.message}>
                  <div>{ruleLabel(a.ruleId)}</div>
                  <div className="muted small">{a.message}</div>
                </td>
                <td>
                  <SeverityBadge severity={a.severity} />
                </td>
                <td>{SOURCE[a.source]}</td>
                <td className="num nowrap">
                  {a.value == null ? '—' : a.value.toFixed(1)} / {a.threshold == null ? '—' : a.threshold}
                </td>
                <td className="nowrap">
                  {a.status === 'resolved'
                    ? `Resolved${a.resolvedReason ? ` (${a.resolvedReason})` : ''}`
                    : a.status === 'acknowledged'
                      ? `Acknowledged${a.acknowledgedBy ? ` by ${a.acknowledgedBy}` : ''}`
                      : 'Active'}
                </td>
                <td>
                  <div className="actions">
                  {a.status === 'active' && (
                    <button disabled={busy === a.id} onClick={() => act(a.id, () => api.ack(a.id))}>
                      Acknowledge
                    </button>
                  )}
                  {a.status !== 'resolved' && (
                    <button disabled={busy === a.id} onClick={() => act(a.id, () => api.resolve(a.id))}>
                      Resolve
                    </button>
                  )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ---- toasts ------------------------------------------------------------------------

interface Toast {
  id: number;
  alert: Alert;
}

const ToastCtx = createContext<{ dismiss: (id: number) => void }>({ dismiss: () => undefined });

/** Shows a toast for every raised alert: critical ones stay until dismissed, warnings hide after 8 s. */
export function ToastHost({ names, children }: { names: Record<number, string>; children?: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timers = useRef(new Map<number, number>());

  const dismiss = useCallback((id: number) => {
    setToasts((t) => t.filter((x) => x.id !== id));
    const tm = timers.current.get(id);
    if (tm) window.clearTimeout(tm);
    timers.current.delete(id);
  }, []);

  useEffect(
    () =>
      subscribe((msg) => {
        if (msg.type !== 'alert' || msg.event !== 'raised') return;
        const id = msg.alert.id;
        setToasts((t) => [...t.filter((x) => x.id !== id), { id, alert: msg.alert }].slice(-5));
        if (msg.alert.severity !== 'critical') timers.current.set(id, window.setTimeout(() => dismiss(id), 8000));
      }),
    [dismiss],
  );

  return (
    <ToastCtx.Provider value={{ dismiss }}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map(({ id, alert }) => (
          <div key={id} className={`toast sev-${alert.severity}`} role={alert.severity === 'critical' ? 'alert' : 'status'}>
            <div className="toast-body">
              <div className="toast-title">
                {SEVERITY[alert.severity].icon} {names[alert.machineId] ?? `Machine ${alert.machineId}`} · {ruleLabel(alert.ruleId)}
                <span className="muted small"> {alert.source === 'ai' ? 'AI' : alert.source === 'threshold' ? 'Plant limit' : 'System'}</span>
              </div>
              <div className="small">{alert.message}</div>
              <Link className="small" to={`/machines/${alert.machineId}`} onClick={() => dismiss(id)}>
                Open machine
              </Link>
            </div>
            <button className="toast-x" aria-label="Dismiss" onClick={() => dismiss(id)}>
              ✕
            </button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToasts = () => useContext(ToastCtx);
