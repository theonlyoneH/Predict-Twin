/**
 * Storage and data retention (admin): database size, rows and oldest data per table, the retention settings from
 * .env, a "Run cleanup now" button and the result of the last run. Server errors are shown as they come
 * (e.g. 409 "retention is off" or "a cleanup is already running").
 */
import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { RetentionRun, StorageReport, StorageTable } from '../types';
import { fmtDateTime, formatDuration, timeAgo } from '../util';
import { IconRefresh } from './icons';
import { Button, EmptyState, Skeleton, useConfirm } from './ui';

export const TABLE_LABEL: Record<string, string> = {
  readings: 'Sensor readings (1 per second)',
  health_scores: 'Health scores (every 5 s)',
  health_history: 'Health history (10-minute)',
  alerts: 'Alerts',
  machine_events: 'Machine events',
};

/** 1536 → "1.5 KB", 3.2e9 → "3.0 GB". */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? v : v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

/** Row estimate as "≈ 1.2 M rows"; small counts as they are. */
export function formatRows(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n === 0) return 'empty';
  const one = (v: number) => (v < 10 ? v.toFixed(1) : String(Math.round(v)));
  if (n >= 1e9) return `≈ ${one(n / 1e9)} B rows`;
  if (n >= 1e6) return `≈ ${one(n / 1e6)} M rows`;
  if (n >= 1e4) return `≈ ${one(n / 1e3)} k rows`;
  return `≈ ${n.toLocaleString()} rows`;
}

export function keepText(t: Pick<StorageTable, 'keepDays'>): string {
  if (t.keepDays == null) return 'Always kept';
  if (t.keepDays === 0) return 'Kept forever';
  return `${t.keepDays} day${t.keepDays === 1 ? '' : 's'}`;
}

const days = (d: number) => (d === 0 ? 'forever' : `${d} day${d === 1 ? '' : 's'}`);

/** One-line summary of what a run deleted: "1,204 readings, 96 health scores; nothing from the history". */
export function deletedText(run: RetentionRun): string {
  const parts = (['readings', 'health_scores', 'health_history'] as const)
    .filter((k) => (run.deleted[k] ?? 0) > 0)
    .map((k) => `${(run.deleted[k] ?? 0).toLocaleString()} ${k === 'readings' ? 'readings' : k === 'health_scores' ? 'health scores' : 'history points'}`);
  return parts.length ? `Deleted ${parts.join(', ')}` : 'Nothing was old enough to delete';
}

export function StorageCard() {
  const confirm = useConfirm();
  const [report, setReport] = useState<StorageReport | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const reload = useCallback(() => {
    api
      .storage()
      .then((r) => {
        setReport(r);
        setLoadError(null);
      })
      .catch((e: Error) => setLoadError(e.message));
  }, []);
  useEffect(reload, [reload]);

  if (loadError && !report) {
    return (
      <section className="card">
        <EmptyState title="Could not load the storage report" action={<Button onClick={reload}>Try again</Button>}>
          {loadError}
        </EmptyState>
      </section>
    );
  }
  if (!report) {
    return (
      <section className="card">
        <Skeleton height={220} />
      </section>
    );
  }

  const { retention: ret, lastRun } = report;
  const runNow = async () => {
    if (
      !(await confirm({
        title: 'Delete old data now?',
        body: `Sensor readings and health scores older than ${days(ret.rawDays)} and 10-minute history older than ${days(ret.historyDays)} are deleted. Alerts and events are kept. This cannot be undone.`,
        confirmLabel: 'Run cleanup',
        danger: true,
      }))
    )
      return;
    setBusy(true);
    setMsg(null);
    try {
      const run = await api.runRetention();
      setMsg(run.error ? { ok: false, text: `Cleanup failed: ${run.error}` } : { ok: true, text: `${deletedText(run)}.` });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
      reload();
    }
  };

  return (
    <section className="card storage-card" aria-label="Storage">
      <div className="section-bar">
        <h2 className="section-title">Storage</h2>
        <div className="bar-actions">
          <span className="badge" title="Size of the whole database on disk">
            Database {formatBytes(report.databaseBytes)}
          </span>
          <Button size="sm" variant="ghost" icon={<IconRefresh size={16} />} onClick={reload}>
            Refresh
          </Button>
        </div>
      </div>

      <div className="table-wrap">
        <table className="data-table storage-table">
          <thead>
            <tr>
              <th>Data</th>
              <th className="num">Rows</th>
              <th className="num">Size</th>
              <th>Oldest</th>
              <th>Kept for</th>
            </tr>
          </thead>
          <tbody>
            {report.tables.map((t) => (
              <tr key={t.table}>
                <td>
                  <span className="cell-title">{TABLE_LABEL[t.table] ?? t.table}</span>
                  <div className="mono small muted">{t.table}</div>
                </td>
                <td className="num nowrap">{formatRows(t.rowsEstimate)}</td>
                <td className="num nowrap">{formatBytes(t.bytes)}</td>
                <td className="nowrap">
                  {t.oldest ? (
                    <>
                      {fmtDateTime.format(new Date(t.oldest))}
                      <div className="muted small">{timeAgo(t.oldest)}</div>
                    </>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
                <td className="nowrap">{keepText(t)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 className="form-h">Retention</h3>
      {ret.enabled ? (
        <dl className="details">
          <dt>Readings, scores</dt>
          <dd>Kept {days(ret.rawDays)}</dd>
          <dt>10-minute history</dt>
          <dd>Kept {days(ret.historyDays)}</dd>
          <dt>Runs</dt>
          <dd>
            {ret.intervalMs > 0 ? `Every ${formatDuration(ret.intervalMs / 1000)}` : 'Only when started here'}
            {ret.nextRunAt && <span className="muted"> · next {fmtDateTime.format(new Date(ret.nextRunAt))}</span>}
            <span className="muted"> · {ret.batchSize.toLocaleString()} rows per batch</span>
          </dd>
        </dl>
      ) : (
        <p className="small">
          <strong>Off: all data is kept.</strong>
        </p>
      )}
      <p className="muted small">
        Set in <span className="mono">.env</span>: <span className="mono">RETENTION_RAW_DAYS</span>, <span className="mono">RETENTION_HISTORY_DAYS</span>,{' '}
        <span className="mono">RETENTION_INTERVAL_MIN</span>, <span className="mono">RETENTION_BATCH</span> (restart the backend after a change). Alerts and
        machine events are never deleted.
      </p>

      <div className="row-actions start">
        <Button variant="primary" disabled={busy || !ret.enabled || ret.running} onClick={runNow}>
          {busy || ret.running ? 'Cleaning up…' : 'Run cleanup now'}
        </Button>
        {!ret.enabled && <span className="muted small">Retention is off, so there is nothing to clean up.</span>}
      </div>
      {msg && (
        <div className={`banner ${msg.ok ? 'banner-ok' : 'banner-error'}`} role={msg.ok ? 'status' : 'alert'}>
          {msg.ok ? '✓' : '✕'} {msg.text}
        </div>
      )}

      <h3 className="form-h">Last cleanup</h3>
      {lastRun ? <LastRun run={lastRun} /> : <p className="muted small">No cleanup has run yet.</p>}
      <p className="muted small">
        The database file does not get smaller after a cleanup: Postgres keeps the freed space and reuses it for new data.
      </p>
    </section>
  );
}

function LastRun({ run }: { run: RetentionRun }) {
  const took = run.finishedAt ? (Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000 : null;
  return (
    <dl className="details last-run">
      <dt>Started</dt>
      <dd>
        {fmtDateTime.format(new Date(run.startedAt))}
        <span className="muted">
          {' '}
          · {run.trigger === 'manual' ? `by ${run.requestedBy ?? 'hand'}` : 'scheduled'}
          {took != null && ` · took ${took < 1 ? '< 1 s' : formatDuration(took)}`}
        </span>
      </dd>
      <dt>Result</dt>
      <dd>
        {!run.finishedAt ? (
          'Still running…'
        ) : run.error ? (
          <span className="error">✕ Failed: {run.error}</span>
        ) : (
          <span>✓ {deletedText(run)}</span>
        )}
      </dd>
      {(run.rawCutoff || run.historyCutoff) && (
        <>
          <dt>Deleted before</dt>
          <dd>
            {run.rawCutoff && <>readings and scores: {fmtDateTime.format(new Date(run.rawCutoff))}</>}
            {run.rawCutoff && run.historyCutoff && <br />}
            {run.historyCutoff && <>history: {fmtDateTime.format(new Date(run.historyCutoff))}</>}
          </dd>
        </>
      )}
    </dl>
  );
}
