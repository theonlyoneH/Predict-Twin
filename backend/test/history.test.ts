import { describe, expect, it, vi } from 'vitest';
import { bucketStart, HealthHistory } from '../src/scoring/history';
import { ScoringWorker } from '../src/scoring/worker';
import type { HealthResult, LiveReading } from '../src/types';

const T0 = Date.parse('2026-12-01T10:00:00Z'); // a 10-minute boundary
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();

function hr(machineId: number, s: number, healthPct: number | null): HealthResult {
  return {
    machineId,
    ts: iso(s),
    anomalyScore: 0.4,
    ifHealth: 99,
    earlyWarning: false,
    mdScore: 1,
    healthPct,
    failureRisk: 1,
    contributions: null,
    deviationSigma: null,
    ttfRealS: null,
    modelVersion: 'v2',
  };
}

describe('bucketStart', () => {
  it('aligns to 10-minute boundaries from 2000-01-01 UTC, like date_bin', () => {
    expect(bucketStart(T0)).toBe(T0);
    expect(bucketStart(T0 + 599_999)).toBe(T0);
    expect(bucketStart(T0 + 600_000)).toBe(T0 + 600_000);
    expect(bucketStart(T0 - 1)).toBe(T0 - 600_000);
  });
});

describe('HealthHistory', () => {
  it('averages rows per bucket and returns the deltas to persist', () => {
    const h = new HealthHistory();
    const deltas = h.add([hr(1, 0, 100), hr(1, 1, 90), hr(1, 600, 80), hr(2, 5, 70), hr(1, 2, null)]);
    expect(deltas).toEqual([
      { machineId: 1, ts: T0, sum: 190, min: 90, n: 2 },
      { machineId: 1, ts: T0 + 600_000, sum: 80, min: 80, n: 1 },
      { machineId: 2, ts: T0, sum: 70, min: 70, n: 1 },
    ]);
    h.add([hr(1, 601, 60)]);
    expect(h.points(1)).toEqual([
      { ts: iso(0), health_pct: 95 },
      { ts: iso(600), health_pct: 70 },
    ]);
  });

  it('merges late rows into the right bucket and caps the length', () => {
    const h = new HealthHistory(600, 3);
    h.add([hr(1, 0, 100), hr(1, 1200, 80)]);
    h.add([hr(1, 600, 90), hr(1, 5, 50)]);
    expect(h.points(1).map((p) => p.health_pct)).toEqual([75, 90, 80]);
    h.add([hr(1, 1800, 70)]);
    expect(h.size(1)).toBe(3);
    expect(h.points(1)[0].ts).toBe(iso(600));
  });

  it('seed replaces and reset clears one machine', () => {
    const h = new HealthHistory();
    h.add([hr(1, 0, 100), hr(2, 0, 100)]);
    h.seed(1, [{ ts: T0 + 600_000, sum: 160, min: 70, n: 2 }, { ts: T0, sum: 99, min: 99, n: 1 }]);
    expect(h.points(1)).toEqual([
      { ts: iso(0), health_pct: 99 },
      { ts: iso(600), health_pct: 80 },
    ]);
    h.reset(1);
    expect(h.size(1)).toBe(0);
    expect(h.size(2)).toBe(1);
  });
});

describe('ScoringWorker with history', () => {
  it('sends the history and stores where the RUL came from', async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init!.body));
      const results = body.readings.map((r: { ts: string }, i: number) => ({
        ts: r.ts, anomaly_score: 0.4, if_health: 90, early_warning: false, md_score: 2, health_pct: 60, failure_risk: 5,
        contributions: null, deviation_sigma: null, warmup: i < 29,
      }));
      return new Response(JSON.stringify({ model_version: 'v2', results,
        latest: { ttf_wall_s: 9e4, ttf_real_s: 9e4, rul_low_s: 8e4, rul_high_s: 1e5, rul_model: 'linear', rul_source: 'history' } }));
    });
    const stored: HealthResult[] = [];
    const hist = [{ ts: iso(-600), health_pct: 70 }];
    const w = new ScoringWorker({
      scorerUrl: 'http://scorer', intervalMs: 5000, minRows: 30, windowS: 300, timeoutMs: 4000,
      getMachines: () => [{ id: 4, name: 'PI1', available: true, speedFactor: null, features: ['temperature'] }],
      featuresFor: () => ['temperature'],
      store: async (rows) => void stored.push(...rows),
      onHealth: () => undefined, onScorerState: () => undefined,
      historyFor: () => hist, historyBucketS: 600,
      fetchImpl: fetchImpl as unknown as typeof fetch, now: () => T0, log: () => undefined,
    });
    for (let s = 0; s < 40; s++) w.push({ machineId: 4, ts: iso(s), values: { temperature: 40 }, quality: 0 } as unknown as LiveReading);
    await w.tick();
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]!.body));
    expect(body.health_history).toEqual(hist);
    expect(body.history_bucket_s).toBe(600);
    const last = stored[stored.length - 1];
    expect(last.rulSource).toBe('history');
    expect(stored[0].rulSource).toBeNull();
  });
});
