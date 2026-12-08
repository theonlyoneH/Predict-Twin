import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockFetch, reply } from '../test/fetchMock';
import { alert } from '../test/fixtures';
import type { WsMessage } from '../types';
import { AlertsTable, ToastHost } from './Alerts';
import { ConfirmProvider } from './ui';

const live = vi.hoisted(() => ({ subs: new Set<(m: unknown) => void>() }));
vi.mock('../live', () => ({
  subscribe: (fn: (m: unknown) => void) => {
    live.subs.add(fn);
    return () => live.subs.delete(fn);
  },
  onOpenChange: () => () => undefined,
}));
const push = (msg: WsMessage) => act(() => live.subs.forEach((fn) => fn(msg)));

afterEach(() => {
  live.subs.clear();
  vi.useRealTimers();
});

const names = { 1: 'M1', 2: 'LASER1' };
const renderTable = (props: Partial<Parameters<typeof AlertsTable>[0]> = {}) =>
  render(
    <MemoryRouter>
      <ConfirmProvider>
        <AlertsTable alerts={[]} names={names} {...props} />
      </ConfirmProvider>
    </MemoryRouter>,
  );

describe('AlertsTable', () => {
  it('shows placeholders while loading and an all-clear message when empty', () => {
    const { unmount } = renderTable({ alerts: null });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    unmount();
    renderTable({ alerts: [], emptyText: 'No open alerts across the fleet.' });
    expect(screen.getByText('All clear')).toBeInTheDocument();
    expect(screen.getByText('No open alerts across the fleet.')).toBeInTheDocument();
  });

  it('lists each alert with machine, severity, value / limit and status', () => {
    renderTable({
      alerts: [
        alert({ id: 1 }),
        alert({ id: 2, machineId: 2, severity: 'critical', source: 'ai', status: 'acknowledged', acknowledgedBy: 'olga', value: null, threshold: null, message: 'AI health low' }),
        alert({ id: 3, machineId: 9, severity: 'info', status: 'resolved', resolvedReason: 'reset', message: 'Old one' }),
      ],
    });
    const [, r1, r2, r3] = screen.getAllByRole('row');
    expect(within(r1).getByRole('link', { name: 'M1' })).toHaveAttribute('href', '/machines/1');
    expect(r1).toHaveTextContent('Warning');
    expect(r1).toHaveTextContent('Plant limit');
    expect(r1).toHaveTextContent('81.2 / 80');
    expect(r1).toHaveTextContent('Active');
    expect(r2).toHaveTextContent('Critical');
    expect(r2).toHaveTextContent('AI model');
    expect(r2).toHaveTextContent('— / —');
    expect(r2).toHaveTextContent('Acknowledged · olga');
    expect(within(r2).queryByRole('button', { name: 'Acknowledge' })).not.toBeInTheDocument();
    expect(within(r2).getByRole('button', { name: 'Resolve' })).toBeInTheDocument();
    expect(within(r3).getByRole('link', { name: '#9' })).toBeInTheDocument();
    expect(r3).toHaveTextContent('Resolved · reset');
    expect(within(r3).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('3 alerts')).toBeInTheDocument();
  });

  it('can hide the machine column on a machine page', () => {
    renderTable({ alerts: [alert()], showMachine: false });
    expect(screen.queryByRole('columnheader', { name: 'Machine' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'M1' })).not.toBeInTheDocument();
  });

  it('acknowledges one alert from its row', async () => {
    const { calls } = mockFetch({ 'POST /api/alerts/1/ack': alert({ status: 'acknowledged' }) });
    renderTable({ alerts: [alert()] });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Acknowledge' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/alerts/1/ack' });
  });

  it('selects only open alerts and resolves them after confirmation', async () => {
    const { calls } = mockFetch({
      'POST /api/alerts/1/resolve': {},
      'POST /api/alerts/2/resolve': {},
    });
    renderTable({
      selectable: true,
      alerts: [alert({ id: 1 }), alert({ id: 2, status: 'acknowledged' }), alert({ id: 3, status: 'resolved' })],
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole('checkbox', { name: 'Select all open alerts' }));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    // only the active one can be acknowledged
    expect(screen.getByRole('button', { name: 'Acknowledge 1' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Resolve 2' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Resolve 2 alerts?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(calls).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Resolve 2' }));
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Resolve' }));
    await waitFor(() => expect(calls.map((c) => c.path).sort()).toEqual(['/api/alerts/1/resolve', '/api/alerts/2/resolve']));
    await waitFor(() => expect(screen.queryByText(/selected/)).not.toBeInTheDocument());
  });

  it('reports which bulk actions failed', async () => {
    mockFetch({
      'POST /api/alerts/1/ack': {},
      'POST /api/alerts/2/ack': reply(403, { error: 'needs role operator' }),
    });
    renderTable({ selectable: true, alerts: [alert({ id: 1 }), alert({ id: 2 })] });
    const user = userEvent.setup();
    await user.click(screen.getByRole('checkbox', { name: 'Select all open alerts' }));
    await user.click(screen.getByRole('button', { name: 'Acknowledge 2' }));
    expect(await screen.findByText(/1 of 2 failed: needs role operator/)).toBeInTheDocument();
  });
});

describe('ToastHost', () => {
  const renderHost = () =>
    render(
      <MemoryRouter>
        <ToastHost names={names} />
      </MemoryRouter>,
    );

  it('shows a toast for a raised alert and drops it when the alert is resolved', () => {
    renderHost();
    push({ type: 'alert', machineId: 1, event: 'raised', alert: alert({ id: 5, message: 'Vibration high' }) });
    const toast = screen.getByRole('status');
    expect(toast).toHaveTextContent('M1');
    expect(toast).toHaveTextContent('Vibration high');
    expect(within(toast).getByRole('link', { name: 'View machine' })).toHaveAttribute('href', '/machines/1');

    push({ type: 'alert', machineId: 1, event: 'resolved', alert: alert({ id: 5, status: 'resolved' }) });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('hides warnings after 8 s but keeps critical alerts until dismissed', async () => {
    vi.useFakeTimers();
    renderHost();
    push({ type: 'alert', machineId: 1, event: 'raised', alert: alert({ id: 1, severity: 'warning', message: 'warn' }) });
    push({ type: 'alert', machineId: 2, event: 'raised', alert: alert({ id: 2, machineId: 2, severity: 'critical', message: 'crit' }) });
    expect(screen.getByText('warn')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(8_100));
    expect(screen.queryByText('warn')).not.toBeInTheDocument();
    const crit = screen.getByRole('alert');
    expect(crit).toHaveTextContent('LASER1');

    vi.useRealTimers();
    await userEvent.setup().click(within(crit).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('acknowledges from the toast', async () => {
    const { calls } = mockFetch({ 'POST /api/alerts/4/ack': {} });
    renderHost();
    push({ type: 'alert', machineId: 1, event: 'raised', alert: alert({ id: 4, severity: 'critical' }) });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Acknowledge' }));
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/api/alerts/4/ack' });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows at most three toasts and folds the rest into "+N more"', () => {
    renderHost();
    for (let id = 1; id <= 5; id++) push({ type: 'alert', machineId: 1, event: 'raised', alert: alert({ id, severity: 'critical', message: `a${id}` }) });
    expect(screen.getAllByRole('alert')).toHaveLength(3);
    expect(screen.getByText('a5')).toBeInTheDocument(); // newest first
    expect(screen.queryByText('a1')).not.toBeInTheDocument();
    expect(screen.getByText('+2 more alerts')).toBeInTheDocument();
  });
});
