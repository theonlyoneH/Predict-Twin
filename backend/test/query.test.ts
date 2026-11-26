import { describe, expect, it } from 'vitest';
import { parseBucket } from '../src/routes/health';
import { HttpError, MAX_LIMIT, parseLimit, parseRange } from '../src/routes/util';

describe('parseBucket', () => {
  it('accepts the allowed buckets and treats empty as none', () => {
    for (const b of ['1s', '5s', '10s', '30s', '1m', '5m', '15m']) expect(parseBucket(b)).toBe(b);
    expect(parseBucket(undefined)).toBeUndefined();
    expect(parseBucket('')).toBeUndefined();
  });

  it('rejects anything else with 400', () => {
    for (const b of ['2s', '1h', '1 minute', 'x', ['1s']]) {
      expect(() => parseBucket(b)).toThrow(HttpError);
      try {
        parseBucket(b);
      } catch (e) {
        expect((e as HttpError).status).toBe(400);
      }
    }
  });
});

describe('parseRange', () => {
  it('defaults to the last 10 minutes', () => {
    const { from, to } = parseRange({});
    expect(to.getTime() - from.getTime()).toBe(10 * 60 * 1000);
  });

  it('parses ISO timestamps', () => {
    const { from, to } = parseRange({ from: '2026-12-01T10:00:00Z', to: '2026-12-01T11:00:00Z' });
    expect(from.toISOString()).toBe('2026-12-01T10:00:00.000Z');
    expect(to.toISOString()).toBe('2026-12-01T11:00:00.000Z');
  });

  it('rejects invalid or reversed ranges', () => {
    expect(() => parseRange({ from: 'yesterday' })).toThrow(HttpError);
    expect(() => parseRange({ to: 'nope' })).toThrow(HttpError);
    expect(() => parseRange({ from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' })).toThrow(/before/);
  });
});

describe('parseLimit', () => {
  it('caps at MAX_LIMIT and falls back on junk', () => {
    expect(parseLimit('10')).toBe(10);
    expect(parseLimit(String(MAX_LIMIT * 2))).toBe(MAX_LIMIT);
    expect(parseLimit('-3')).toBe(5000);
    expect(parseLimit('abc')).toBe(5000);
    expect(parseLimit(undefined, 300)).toBe(300);
  });
});
