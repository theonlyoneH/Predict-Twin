import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AuthGate } from '../auth';
import { deletedText, formatBytes, formatRows, keepText } from '../components/StorageCard';
import { ConfirmProvider } from '../components/ui';
import { mockFetch, reply } from '../test/fetchMock';
import type { RetentionRun, StorageReport } from '../types';
import { SystemPage } from './SystemPage';

vi.mock('../live', () => ({ subscribe: () => () => undefined, onOpenChange: () => () => undefined, lastStatus: () => null }));

const ADMIN = { name: 'boss', role: 'admin' as const, source: 'db' as const };

const run = (over: Partial<RetentionRun> = {}): RetentionRun => ({
  id: 7,
  startedAt: '2026-12-09T03:00:00.000Z',
  finishedAt: '2026-12-09T03:00:02.500Z',
  trigger: 'schedule',
  rawCutoff: '2026-12-02T03:00:00.000Z',
  historyCutoff: '2024-12-09T03:00:00.000Z',
  deleted: { readings: 1_204_000, health_scores: 96_000 },
  error: null,
  requestedBy: null,
  ...over,
});

const report = (over: Partial<StorageReport['retention']> = {}, lastRun: RetentionRun | null = run()): StorageReport => ({
  databaseBytes: 3.2 * 1024 ** 3,
  tables: [
    { table: 'readings', bytes: 2.5 * 1024 **3, rowsEstimate: 12_345_678, oldest: '2026-12-02T03:00:00.000Z', newest: '2026-12-09T09:00:00.000Z', keepDays: 7 },
    { table: 'health_scores', bytes: 400 * 1024 ** 2, rowsEstimate: 2_400_000, oldest: '2026-12-02T03:00:00.000Z', newest: '2026-12-09T09:00:00.000Z', keepDays: 7 },
    { table: 'health_history', bytes: 2 * 1024 ** 2, rowsEstimate: 9_000, oldest: '2026-10-20T00:00:00.000Z', newest: '2026-12-09T09:00:00.000Z', keepDays: 730 },
    { table: 'alerts', bytes: 300 * 1024, rowsEstimate: 812, oldest: '2026-10-20T00:00:00.000Z', newest: '2026-12-09T08:00:00.000Z', keepDays: null },
    { table: 'machine_events', bytes: 0, rowsEstimate: 0, oldest: null, newest: null, keepDays: null },
  ],
  retention: { enabled: true, rawDays: 7, historyDays: 730, intervalMs: 3_600_000, batchSize: 5000, running: false, nextRunAt: '2026-12-09T10:00:00.000Z', ...over },
  lastRun,
});

function renderPage(routes: Record<string, unknown>, me: unknown = ADMIN) {
  const { calls } = mockFetch({ 'GET /api/auth/me': { enabled: true, user: me }, ...routes });
  render(
    <MemoryRouter>
      <AuthGate>
        <ConfirmProvider>
          <SystemPage />
        </ConfirmProvider>
      </AuthGate>
    </MemoryRouter>,
  );
  return calls;
}
const loc = (n: number) => n.toLocaleString();
const row = (label: RegExp) => screen.getByRole('row', { name: label });

describe('storage formatting', () => {
  it('formats sizes, row estimates and keep periods', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(3.2 * 1024 ** 3)).toBe('3.2 GB');
    expect(formatBytes(250 * 1024 ** 2)).toBe('250 MB');
    expect(formatRows(0)).toBe('empty');
    expect(formatRows(812)).toBe(`≈ ${loc(812)} rows`);
    expect(formatRows(1_234_567)).toBe('≈ 1.2 M rows');
    expect(formatRows(45_000)).toBe('≈ 45 k rows');
    expect(keepText({ keepDays: null })).toBe('Always kept');
    expect(keepText({ keepDays: 0 })).toBe('Kept forever');
    expect(keepText({ keepDays: 1 })).toBe('1 day');
    expect(keepText({ keepDays: 730 })).toBe('730 days');
    expect(deletedText(run())).toBe(`Deleted ${loc(1_204_000)} readings, ${loc(96_000)} health scores`);
    expect(deletedText(run({ deleted: {} }))).toBe('Nothing was old enough to delete');
  });
});

describe('System page', () => {
  it('shows the database size, each table and the retention settings', async () => {
    renderPage({ 'GET /api/system/storage': report() });
    expect(await screen.findByText('Database 3.2 GB')).toBeInTheDocument();

    const readings = row(/Sensor readings/);
    expect(readings).toHaveTextContent('≈ 12 M rows');
    expect(readings).toHaveTextContent('2.5 GB');
    expect(readings).toHaveTextContent('7 days');
    expect(row(/Health history/)).toHaveTextContent('730 days');
    expect(row(/^Alerts/)).toHaveTextContent('Always kept');
    const events = row(/Machine events/);
    expect(events).toHaveTextContent('empty');
    expect(events).toHaveTextContent('—');

    expect(screen.getByText('Kept 7 days')).toBeInTheDocument();
    expect(screen.getByText(/Every 60 min/)).toBeInTheDocument();
    expect(screen.getByText(`✓ Deleted ${loc(1_204_000)} readings, ${loc(96_000)} health scores`, { exact: false })).toBeInTheDocument();
    expect(screen.getByText(/scheduled · took 3 s/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run cleanup now' })).toBeEnabled();
  });

  it('runs a cleanup after confirming and shows the result, then reloads', async () => {
    const user = userEvent.setup();
    let n = 0;
    const calls = renderPage({
      'GET /api/system/storage': () => (n++ === 0 ? report() : report({}, run({ id: 8, trigger: 'manual', requestedBy: 'boss', deleted: { readings: 500 } }))),
      'POST /api/system/retention/run': run({ id: 8, trigger: 'manual', requestedBy: 'boss', deleted: { readings: 500 } }),
    });
    await user.click(await screen.findByRole('button', { name: 'Run cleanup now' }));
    const dlg = screen.getByRole('alertdialog');
    expect(dlg).toHaveTextContent('older than 7 days');
    expect(dlg).toHaveTextContent('older than 730 days');
    await user.click(within(dlg).getByRole('button', { name: 'Run cleanup' }));

    expect(await screen.findByRole('status')).toHaveTextContent('✓ Deleted 500 readings.');
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/api/system/retention/run')).toHaveLength(1);
    await waitFor(() => expect(screen.getByText(/by boss/)).toBeInTheDocument());
  });

  it('does nothing when the confirm dialog is cancelled', async () => {
    const user = userEvent.setup();
    const calls = renderPage({ 'GET /api/system/storage': report() });
    await user.click(await screen.findByRole('button', { name: 'Run cleanup now' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('shows the server message as is (409)', async () => {
    const user = userEvent.setup();
    renderPage({
      'GET /api/system/storage': report(),
      'POST /api/system/retention/run': reply(409, { error: 'a cleanup is already running' }),
    });
    await user.click(await screen.findByRole('button', { name: 'Run cleanup now' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Run cleanup' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('✕ a cleanup is already running');
  });

  it('shows a failed run (200 with error) as a failure', async () => {
    const user = userEvent.setup();
    renderPage({
      'GET /api/system/storage': report({}, run({ error: 'disk full' })),
      'POST /api/system/retention/run': run({ id: 9, error: 'statement timeout', deleted: {} }),
    });
    expect(await screen.findByText('✕ Failed: disk full')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Run cleanup now' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Run cleanup' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Cleanup failed: statement timeout');
  });

  it('retention off: says all data is kept and disables the button', async () => {
    renderPage({ 'GET /api/system/storage': report({ enabled: false, rawDays: 0, historyDays: 0, intervalMs: 0, nextRunAt: null }, null) });
    expect(await screen.findByText('Off: all data is kept.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Run cleanup now' })).toBeDisabled();
    expect(screen.getByText('No cleanup has run yet.')).toBeInTheDocument();
  });

  it('a cleanup that is running disables the button', async () => {
    renderPage({ 'GET /api/system/storage': report({ running: true }, run({ finishedAt: null })) });
    expect(await screen.findByRole('button', { name: 'Cleaning up…' })).toBeDisabled();
    expect(screen.getByText('Still running…')).toBeInTheDocument();
  });

  it('shows a load error with a retry', async () => {
    renderPage({ 'GET /api/system/storage': reply(500, { error: 'database unreachable' }) });
    expect(await screen.findByText('Could not load the storage report')).toBeInTheDocument();
    expect(screen.getByText('database unreachable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('is admin only: operators see a note and the API is not called', async () => {
    const calls = renderPage({}, { name: 'olga', role: 'operator', source: 'db' });
    expect(await screen.findByText('Admins only')).toBeInTheDocument();
    expect(calls.some((c) => c.path === '/api/system/storage')).toBe(false);
  });
});
