import { describe, expect, it, vi } from 'vitest';
import { RingBuffer } from '../src/scoring/ringBuffer';
import { newResults, ScoringWorker, type ScorerResult, type WorkerOptions } from '../src/scoring/worker';
import type { HealthResult, LiveReading, ScorerState } from '../src/types';

const T0 = Date.parse('2026-12-01T10:00:00Z');
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();

function reading(machineId: number, s: number, quality = 0): LiveReading {
  const values = { temperature: 55, vibration: 1.8, current: 12, rpm: 1480 };
  return { machineId, ts: iso(s), values, ...values, quality, simMode: 'normal', simWear: 0 };
}

function result(s: number, warmup = false): ScorerResult {
  return {
    ts: iso(s),
    anomaly_score: 0.45,
    if_health: 99,
    early_warning: false,
    md_score: 1.9,
    health_pct: 98,
    failure_risk: 1,
    contributions: { temperature: 0.25, vibration: 0.25, current: 0.25, rpm: 0.25 },
    deviation_sigma: { temperature: 0.5, vibration: 0.5, current: 0.5, rpm: 0.5 },
    warmup,
  };
}

/** A fake /score that echoes one result per reading (first 29 flagged warmup). */
function echoScorer() {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init!.body));
    const results = body.readings.map((r: { ts: string }, i: number) => ({ ...result(0, i < 29), ts: r.ts }));
    return new Response(JSON.stringify({ model_version: 'v2', results, latest: { ttf_wall_s: null, ttf_real_s: 1234, rul_low_s: 1000, rul_high_s: 1500, rul_model: 'linear' } }), {
      status: 200,
    });
  });
}

function makeWorker(over: Partial<WorkerOptions> = {}) {
  const stored: HealthResult[] = [];
  const health: HealthResult[] = [];
  const states: ScorerState[] = [];
  let now = T0;
  const w = new ScoringWorker({
    scorerUrl: 'http://scorer',
    intervalMs: 5000,
    minRows: 30,
    windowS: 300,
    timeoutMs: 4000,
    getMachines: () => [{ id: 1, name: 'M1', available: true, speedFactor: 51840, features: ['temperature', 'vibration', 'current', 'rpm'] }],
    store: async (rows) => {
      stored.push(...rows);
    },
    onHealth: (h) => health.push(h),
    onScorerState: (s) => states.push(s),
    fetchImpl: echoScorer() as unknown as typeof fetch,
    now: () => now,
    log: () => undefined,
    ...over,
  });
  return { w, stored, health, states, advance: (ms: number) => (now += ms) };
}

describe('RingBuffer', () => {
  it('keeps insertion order and drops the oldest past capacity', () => {
    const b = new RingBuffer<number>(3);
    [1, 2, 3, 4, 5].forEach((x) => b.push(x));
    expect(b.toArray()).toEqual([3, 4, 5]);
    expect(b.size).toBe(3);
    expect(b.last()).toBe(5);
    b.clear();
    expect(b.toArray()).toEqual([]);
    expect(b.last()).toBeUndefined();
  });

  it('rejects a non-positive capacity', () => {
    expect(() => new RingBuffer(0)).toThrow();
  });
});

describe('newResults', () => {
  it('keeps only results after the last stored ts and outside warm-up', () => {
    const rs = [result(1, true), result(2), result(3), result(4)];
    expect(newResults(rs, undefined).map((r) => r.ts)).toEqual([iso(2), iso(3), iso(4)]);
    expect(newResults(rs, T0 + 3000).map((r) => r.ts)).toEqual([iso(4)]);
  });
});

describe('ScoringWorker', () => {
  it('buffers only usable readings, in increasing ts order, up to capacity', () => {
    const { w } = makeWorker({ capacity: 600 });
    w.push(reading(1, 0));
    w.push(reading(1, 1, 2)); // bad quality
    w.push({ ...reading(1, 2), values: { temperature: 55, vibration: 1.8, current: 12, rpm: null } });
    w.push(reading(1, 0)); // duplicate ts
    w.push(reading(1, 3, 1)); // uncertain is fine
    expect(w.bufferSize(1)).toBe(2);
    for (let s = 4; s < 700; s++) w.push(reading(1, s));
    expect(w.bufferSize(1)).toBe(600);
  });

  it('does not score below minRows', async () => {
    const fetchImpl = echoScorer();
    const { w, stored } = makeWorker({ fetchImpl: fetchImpl as unknown as typeof fetch });
    for (let s = 0; s < 29; s++) w.push(reading(1, s));
    await w.tick();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(stored).toHaveLength(0);
  });

  it('stores only new, non-warm-up results and broadcasts the newest with TTF', async () => {
    const fetchImpl = echoScorer();
    const { w, stored, health, states } = makeWorker({ fetchImpl: fetchImpl as unknown as typeof fetch });
    for (let s = 0; s < 40; s++) w.push(reading(1, s));
    await w.tick();
    expect(stored.map((r) => r.ts)).toEqual(Array.from({ length: 11 }, (_, i) => iso(29 + i)));
    expect(health).toHaveLength(1);
    expect(health[0].ts).toBe(iso(39));
    expect(health[0].ttfRealS).toBe(1234);
    expect([health[0].rulLowS, health[0].rulHighS]).toEqual([1000, 1500]);
    expect(stored[0].ttfRealS).toBeNull();
    expect(states).toEqual(['up']);

    for (let s = 40; s < 45; s++) w.push(reading(1, s));
    await w.tick();
    expect(stored.slice(11).map((r) => r.ts)).toEqual([iso(40), iso(41), iso(42), iso(43), iso(44)]);
    const body = JSON.parse(String(fetchImpl.mock.calls[1][1]!.body));
    expect(body).toMatchObject({ machine: 'M1', speed_factor: 51840 });
  });

  it('sends only the last windowS seconds', async () => {
    const fetchImpl = echoScorer();
    const { w } = makeWorker({ fetchImpl: fetchImpl as unknown as typeof fetch, windowS: 60 });
    for (let s = 0; s < 200; s++) w.push(reading(1, s));
    await w.tick();
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]!.body));
    expect(body.readings).toHaveLength(60);
    expect(body.readings[0].ts).toBe(iso(140));
  });

  it('reset clears the buffer and lastScoredTs', async () => {
    const { w, stored } = makeWorker();
    for (let s = 0; s < 40; s++) w.push(reading(1, s));
    await w.tick();
    w.reset(1);
    expect(w.bufferSize(1)).toBe(0);
    expect(w.getLatest(1)).toBeUndefined();
    for (let s = 100; s < 135; s++) w.push(reading(1, s));
    stored.length = 0;
    await w.tick();
    // warm-up applies again after reset: first result is the 30th new reading
    expect(stored[0].ts).toBe(iso(129));
  });

  it('scorer down: sets state, backs off, never throws, then recovers', async () => {
    let up = false;
    const flaky = vi.fn(async (url: string, init?: RequestInit) => {
      if (!up) throw new TypeError('fetch failed');
      return echoScorer()(url, init);
    });
    const { w, states, advance, stored } = makeWorker({ fetchImpl: flaky as unknown as typeof fetch });
    for (let s = 0; s < 40; s++) w.push(reading(1, s));

    await expect(w.tick()).resolves.toBeUndefined();
    expect(w.getState()).toBe('down');
    expect(states).toEqual(['down']);
    expect(flaky).toHaveBeenCalledTimes(1);

    await w.tick(); // still inside the 5 s backoff: no request
    expect(flaky).toHaveBeenCalledTimes(1);

    advance(5_001);
    await w.tick(); // second failure: backoff doubles to 10 s
    expect(flaky).toHaveBeenCalledTimes(2);
    advance(5_001);
    await w.tick();
    expect(flaky).toHaveBeenCalledTimes(2);

    up = true;
    advance(5_000);
    await w.tick();
    expect(w.getState()).toBe('up');
    expect(states).toEqual(['down', 'up']);
    expect(stored.length).toBeGreaterThan(0);
  });

  it('untrained answer: nothing stored, model status reported', async () => {
    const untrained = vi.fn(async () => new Response(JSON.stringify({ status: 'untrained', model_version: null, results: [] }), { status: 200 }));
    const models: string[] = [];
    const { w, stored } = makeWorker({ fetchImpl: untrained as unknown as typeof fetch, onModel: (_id, st) => models.push(st) });
    for (let s = 0; s < 40; s++) w.push(reading(1, s));
    await w.tick();
    expect(stored).toHaveLength(0);
    expect(models).toEqual(['untrained']);
  });

  it('sends only the configured features', async () => {
    const fetchImpl = echoScorer();
    const { w } = makeWorker({
      fetchImpl: fetchImpl as unknown as typeof fetch,
      featuresFor: () => ['temperature', 'rpm'],
      getMachines: () => [{ id: 1, name: 'M1', available: true, speedFactor: null, features: ['temperature', 'rpm'] }],
    });
    for (let s = 0; s < 40; s++) w.push(reading(1, s));
    await w.tick();
    const body = JSON.parse(String(fetchImpl.mock.calls[0][1]!.body));
    expect(Object.keys(body.readings[0]).sort()).toEqual(['rpm', 'temperature', 'ts']);
    expect(body.features).toEqual(['temperature', 'rpm']);
  });

  it('a 4xx (bad request) is logged but does not mark the scorer down', async () => {
    const bad = vi.fn(async () => new Response('{"detail":"bad"}', { status: 422 }));
    const log = vi.fn();
    const { w, states } = makeWorker({ fetchImpl: bad as unknown as typeof fetch, log });
    for (let s = 0; s < 40; s++) w.push(reading(1, s));
    await w.tick();
    expect(states).toEqual(['up']);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('422'));
  });

  it('a store failure does not mark the scorer down', async () => {
    const { w, states } = makeWorker({
      store: async () => {
        throw new Error('db down');
      },
    });
    for (let s = 0; s < 40; s++) w.push(reading(1, s));
    await w.tick();
    expect(states).toEqual(['up']);
  });

  it('skips a tick while the previous one is still running', async () => {
    let release!: () => void;
    const slow = vi.fn(
      (url: string, init?: RequestInit) =>
        new Promise<Response>((resolve) => {
          release = () => resolve(echoScorer()(url, init) as unknown as Response);
        }),
    );
    const { w } = makeWorker({ fetchImpl: slow as unknown as typeof fetch });
    for (let s = 0; s < 40; s++) w.push(reading(1, s));
    const first = w.tick();
    await w.tick();
    expect(slow).toHaveBeenCalledTimes(1);
    release();
    await first;
  });
});

describe('ScoringWorker concurrency', () => {
  const machines = Array.from({ length: 10 }, (_, i) => ({
    id: i + 1, name: `P${i + 1}`, available: true, speedFactor: 51840, features: ['temperature', 'vibration', 'current', 'rpm'],
  }));

  it('keeps at most `concurrency` /score requests in flight and scores every machine', async () => {
    let inFlight = 0;
    let peak = 0;
    const inner = echoScorer();
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return inner(url, init);
    });
    const { w, health } = makeWorker({ concurrency: 3, getMachines: () => machines, fetchImpl: fetchImpl as unknown as typeof fetch });
    for (const m of machines) for (let s = 0; s < 40; s++) w.push(reading(m.id, s));
    await w.tick();
    expect(fetchImpl).toHaveBeenCalledTimes(10);
    expect(peak).toBe(3);
    expect(new Set(health.map((h) => h.machineId)).size).toBe(10);
  });

  it('stops the pass after one batch when the scorer is unreachable', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    const { w, states } = makeWorker({ concurrency: 2, getMachines: () => machines, fetchImpl: fetchImpl as unknown as typeof fetch });
    for (const m of machines) for (let s = 0; s < 40; s++) w.push(reading(m.id, s));
    await w.tick();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(states).toEqual(['down']);
  });
});

describe('ScoringWorker batches (v1.2)', () => {
  const machines = Array.from({ length: 10 }, (_, i) => ({
    id: i + 1, name: `P${i + 1}`, available: true, speedFactor: 51840, features: ['temperature', 'vibration', 'current', 'rpm'],
  }));
  /** A fake scorer with /score/batch: echoes each item like echoScorer; `fail` names get a per-item 422. */
  function batchScorer(fail: string[] = []) {
    const single = echoScorer();
    return vi.fn(async (url: string, init?: RequestInit) => {
      if (!url.endsWith('/score/batch')) return single(url, init);
      const { items } = JSON.parse(String(init!.body)) as { items: { machine: string }[] };
      const results = await Promise.all(
        items.map(async (it) =>
          fail.includes(it.machine)
            ? { ok: false, status_code: 422, error: 'readings are missing model features' }
            : { ok: true, status_code: 200, result: await (await single(url, { body: JSON.stringify(it) })).json() },
        ),
      );
      return new Response(JSON.stringify({ results }), { status: 200 });
    });
  }
  const fill = (w: ScoringWorker, upTo = 40) => {
    for (const m of machines) for (let s = 0; s < upTo; s++) w.push(reading(m.id, s));
  };

  it('sends machines in batches of batchSize and stores every machine', async () => {
    const fetchImpl = batchScorer();
    const { w, health, stored } = makeWorker({ batchSize: 4, getMachines: () => machines, fetchImpl: fetchImpl as unknown as typeof fetch });
    fill(w);
    await w.tick();
    const sizes = fetchImpl.mock.calls.map(([url, init]) => (expect(url).toBe('http://scorer/score/batch'), JSON.parse(String(init!.body)).items.length));
    expect(sizes.sort()).toEqual([2, 4, 4]);
    expect(new Set(health.map((h) => h.machineId)).size).toBe(10);
    expect(stored.filter((h) => h.machineId === 3)).toHaveLength(11); // 40 readings - 29 warm-up
  });

  it('sends `since` once a machine has stored results', async () => {
    const fetchImpl = batchScorer();
    const { w } = makeWorker({ batchSize: 10, getMachines: () => machines, fetchImpl: fetchImpl as unknown as typeof fetch });
    fill(w);
    await w.tick();
    for (const m of machines) w.push(reading(m.id, 40));
    await w.tick();
    const [first, second] = fetchImpl.mock.calls.map(([, init]) => JSON.parse(String(init!.body)).items[0]);
    expect(first.since).toBeUndefined();
    expect(second.since).toBe(iso(39));
  });

  it('a failed item is logged without marking the scorer down or failing the others', async () => {
    const logs: string[] = [];
    const { w, health, states } = makeWorker({
      batchSize: 10,
      getMachines: () => machines,
      fetchImpl: batchScorer(['P2']) as unknown as typeof fetch,
      log: (m) => logs.push(m),
    });
    fill(w);
    await w.tick();
    expect(new Set(health.map((h) => h.machineId)).size).toBe(9);
    expect(logs.some((l) => l.includes('P2: /score 422'))).toBe(true);
    expect(states).toEqual(['up']);
  });

  it('falls back to one /score per machine when the scorer has no /score/batch', async () => {
    const single = echoScorer();
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) =>
      url.endsWith('/score/batch') ? new Response('Not Found', { status: 404 }) : single(url, init),
    );
    const { w, health } = makeWorker({ batchSize: 5, getMachines: () => machines, fetchImpl: fetchImpl as unknown as typeof fetch });
    fill(w);
    await w.tick();
    expect(new Set(health.map((h) => h.machineId)).size).toBe(10);
    await w.tick();
    const batchCalls = fetchImpl.mock.calls.filter(([url]) => url.endsWith('/score/batch')).length;
    expect(batchCalls).toBeLessThanOrEqual(2); // only the batches in flight before the first 404 came back
  });

  it('an unreachable scorer fails the whole batch and backs off', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    const { w, states } = makeWorker({ batchSize: 5, concurrency: 1, getMachines: () => machines, fetchImpl: fetchImpl as unknown as typeof fetch });
    fill(w);
    await w.tick();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(states).toEqual(['down']);
  });
});

describe('ScoringWorker batch timeout (v1.2)', () => {
  it('gives a batch timeoutMs plus a budget per machine', async () => {
    vi.useFakeTimers();
    try {
      const machines = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, name: `P${i + 1}`, available: true, speedFactor: 1, features: ['temperature', 'vibration', 'current', 'rpm'] }));
      let aborted = -1;
      const started = Date.now();
      const fetchImpl = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_, rej) => {
        init!.signal!.addEventListener('abort', () => {
          aborted = Date.now() - started;
          rej(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      }));
      const { w } = makeWorker({ batchSize: 10, timeoutMs: 1000, batchTimeoutPerMachineMs: 200, getMachines: () => machines, fetchImpl: fetchImpl as unknown as typeof fetch });
      for (const m of machines) for (let s = 0; s < 40; s++) w.push(reading(m.id, s));
      const tick = w.tick();
      await vi.advanceTimersByTimeAsync(2_999);
      expect(aborted).toBe(-1);
      await vi.advanceTimersByTimeAsync(2);
      await tick;
      expect(aborted).toBe(3000); // 1000 + 10 x 200
    } finally {
      vi.useRealTimers();
    }
  });
});
