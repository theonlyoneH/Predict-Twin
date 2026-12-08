import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { health } from '../test/fixtures';
import { formatDuration } from '../util';
import { RulCard } from './RulCard';

const DAY = 86400;

describe('formatDuration', () => {
  it.each([
    [30, '30 s'],
    [89, '89 s'],
    [90, '2 min'],
    [5399, '90 min'],
    [5400, '2 h'],
    [2 * DAY - 1, '48 h'],
    [2 * DAY, '2 days'],
    [41.4 * DAY, '41 days'],
  ])('%d s -> %s', (s, text) => expect(formatDuration(s)).toBe(text));
});

describe('RulCard', () => {
  const value = () => screen.getByText('Remaining useful life').nextElementSibling!;
  const help = () => value().nextElementSibling!;

  it('is blank while there is no health result yet', () => {
    render(<RulCard health={null} simulated={null} />);
    expect(value()).toHaveTextContent('—');
    expect(help()).toHaveTextContent('Shown while health is falling');
  });

  it('is blank while health is not falling; a real machine says it needs a trend', () => {
    const { rerender } = render(<RulCard health={health()} simulated />);
    expect(value()).toHaveTextContent('—');
    expect(help()).toHaveTextContent(/^Shown while health is falling$/);
    rerender(<RulCard health={health()} simulated={false} />);
    expect(help()).toHaveTextContent('Shown while health is falling (needs a trend)');
  });

  it('shows the estimate with its 80 % range', () => {
    render(<RulCard health={health({ ttfRealS: 41 * DAY, rulLowS: 30 * DAY, rulHighS: 55 * DAY })} simulated />);
    expect(value()).toHaveTextContent('≈ 41 days');
    expect(help()).toHaveTextContent('80 % range 30 days – 55 days · at real speed');
  });

  it('shows the estimate alone when the range is missing', () => {
    render(<RulCard health={health({ ttfRealS: 3 * 3600, rulLowS: 3600, rulHighS: null })} simulated />);
    expect(value()).toHaveTextContent('≈ 3 h');
    expect(help()).toHaveTextContent('Estimate · at real speed');
  });

  it('shows 0 s instead of a dash when the machine is at the end of its life', () => {
    render(<RulCard health={health({ ttfRealS: 0, rulLowS: 0, rulHighS: 0 })} simulated />);
    expect(value()).toHaveTextContent('≈ 0 s');
  });
});
