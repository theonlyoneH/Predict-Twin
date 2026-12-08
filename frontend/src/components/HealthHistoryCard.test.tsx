import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { historySpanDays } from '../hooks/useData';
import { health } from '../test/fixtures';
import type { HealthHistoryPoint } from '../types';
import { formatSpan, HealthHistoryCard } from './HealthHistoryCard';
import { RulCard } from './RulCard';

const NOW = Date.parse('2026-12-08T12:00:00.000Z');
const DAY = 86_400_000;
const pt = (msAgo: number, healthPct: number, healthMin = healthPct - 2, n = 120): HealthHistoryPoint => ({
  ts: new Date(NOW - msAgo).toISOString(),
  healthPct,
  healthMin,
  n,
});

describe('history helpers', () => {
  it('measures the span from the first bucket to the end of the last', () => {
    expect(historySpanDays(null)).toBe(0);
    expect(historySpanDays([])).toBe(0);
    expect(historySpanDays([pt(0, 90)])).toBeCloseTo(10 / 1440);
    expect(historySpanDays([pt(3 * DAY, 90), pt(0, 80)])).toBeCloseTo(3 + 10 / 1440);
  });

  it.each([
    [10 / 1440, '10 min'],
    [0.25, '6 h'],
    [2, '2 days'],
    [3.46, '3.5 days'],
    [12.6, '13 days'],
  ])('%f days -> %s', (d, text) => expect(formatSpan(d)).toBe(text));
});

describe('HealthHistoryCard', () => {
  it('explains an empty history', () => {
    render(<HealthHistoryCard points={[]} nowMs={NOW} />);
    expect(screen.getByText(/No long-term history yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeDisabled();
  });

  it('says when the backend has no history', () => {
    render(<HealthHistoryCard points={null} error="404 Not Found" nowMs={NOW} />);
    expect(screen.getByText('Long-term history is not available: 404 Not Found')).toBeInTheDocument();
  });

  it('shows the last 7 days by default and all 30 on request', async () => {
    const points = [pt(20 * DAY, 99, 97), pt(6 * DAY, 90, 70), pt(DAY, 60, 55)];
    render(<HealthHistoryCard points={points} nowMs={NOW} />);
    const card = screen.getByRole('region', { name: 'Long-term health' });
    expect(card).toHaveTextContent('19 days of history · one point per 10 min · lowest 55 % in range');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Table' }));
    let rows = within(card).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('60.055.0120'); // newest first: mean, lowest, scores

    await user.click(screen.getByRole('button', { name: '30 days' }));
    rows = within(card).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(rows[2]).toHaveTextContent('99.097.0');
  });

  it('says so when the history is older than the range', () => {
    render(<HealthHistoryCard points={[pt(10 * DAY, 99)]} nowMs={NOW} />);
    expect(screen.getByText('No history in the last 7 days.')).toBeInTheDocument();
  });
});

describe('RulCard with the long-term history', () => {
  const rul = { ttfRealS: 40 * 86400, rulLowS: 30 * 86400, rulHighS: 52 * 86400 };

  it('names how much history the estimate came from', () => {
    render(<RulCard health={health({ ...rul, rulSource: 'history' })} simulated={false} historyDays={12.4} />);
    expect(screen.getByText('80 % range 30 days – 52 days · from 12 days of history')).toBeInTheDocument();
  });

  it('falls back to a general wording while the history length is unknown', () => {
    render(<RulCard health={health({ ...rul, rulSource: 'history', rulHighS: null })} simulated={false} historyDays={0} />);
    expect(screen.getByText('Estimate · from the long-term history')).toBeInTheDocument();
  });

  it('keeps "at real speed" for the fast-simulator window', () => {
    render(<RulCard health={health({ ...rul, rulSource: 'window' })} simulated historyDays={3} />);
    expect(screen.getByText('80 % range 30 days – 52 days · at real speed')).toBeInTheDocument();
  });
});
