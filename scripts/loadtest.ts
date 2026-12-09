/**
 * Load test: many simulated pumps through the whole pipeline (OPC UA -> backend -> Postgres -> scorer).
 *
 * The services run on their own (spare) ports so a normal `npm run dev` is not disturbed, against a database you
 * can throw away. Start them first (PowerShell / bash, from the repo root):
 *
 *   cd backend && npx tsx ../scripts/loadtest.ts --make-machines 200 > ../simulator/loadtest.machines.json
 *   simulator:  OPCUA_PORT=4850 MACHINES_FILE=loadtest.machines.json ADDED_MACHINES_FILE=loadtest.added.json npm --prefix simulator start
 *   scorer:     node scripts/py.mjs -m uvicorn service.app:app --port 8010
 *   backend:    DATABASE_URL=<test db> PORT=4100 SCORER_URL=http://localhost:8010 npm --prefix backend start
 *
 * then:  cd backend && npx tsx ../scripts/loadtest.ts --api http://localhost:4100 --steps 25,50,100,200 --minutes 3
 *
 * For every step N it registers pumps LT001..LTN (pump profile, scored by the default pump model), waits for them
 * to warm up, and measures over a window: readings and health rows stored per second, how far scoring lags behind
 * (now - newest health row per machine), API latency, database growth and CPU / RAM of backend, scorer, simulator
 * and the Postgres container. Results go to scripts/loadtest-results.md (--out to change). --cleanup deletes the
 * LT machines at the end. With login on, set PT_USER / PT_PASSWORD.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const arg = (name: string, d: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};

// ---- machines file for the simulator ---------------------------------------------------------
if (process.argv.includes('--make-machines')) {
  const n = Number(arg('make-machines', '200'));
  // every 10th pump wears slowly (alerts and RUL appear during the run); the rest run normally
  const list = Array.from({ length: n }, (_, i) => ({
    name: name(i + 1),
    seed: 1000 + i,
    wearRateMultiplier: i % 10 === 9 ? 0.2 : 1,
    initialMode: i % 10 === 9 ? 'degrading' : 'normal',
    initialWear: 0,
  }));
  process.stdout.write(JSON.stringify(list, null, 1));
  process.exit(0);
}

function name(i: number): string {
  return `LT${String(i).padStart(3, '0')}`;
}

const API = arg('api', 'http://localhost:4100').replace(/\/$/, '') + '/api';
const ENDPOINT = arg('endpoint', 'opc.tcp://localhost:4850/UA/PredictTwin');
const STEPS = arg('steps', '25,50,100,200').split(',').map(Number);
const WINDOW_S = Number(arg('minutes', '3')) * 60;
const WARMUP_S = Number(arg('warmup', '60'));
const OUT = resolve(arg('out', resolve(__dirname, 'loadtest-results.md')));
const DB_CONTAINER = arg('db-container', 'predict-twin-db');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (m: string) => console.log(`[load ${String(Math.round((Date.now() - t0) / 1000)).padStart(5)} s] ${m}`);

let AUTH: Record<string, string> = {};
async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(API + path, { ...init, headers: { 'Content-Type': 'application/json', ...AUTH } });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${path}: ${res.status} ${body.error ?? ''}`);
  return body;
}

// ---- measurements ------------------------------------------------------------------------------

interface ProcSample {
  cpuS: number;
  rssMb: number;
}

/** CPU seconds and RSS of the processes whose command line matches each pattern (Windows: CIM, else ps). */
function sampleProcs(patterns: Record<string, RegExp>): Record<string, ProcSample> {
  const out: Record<string, ProcSample> = Object.fromEntries(Object.keys(patterns).map((k) => [k, { cpuS: 0, rssMb: 0 }]));
  let rows: { pid: number; ppid: number; cmd: string; cpuS: number; rssMb: number }[] = [];
  if (process.platform === 'win32') {
    const ps =
      "Get-CimInstance Win32_Process -Filter \"Name='node.exe' OR Name='python.exe'\" | ForEach-Object { " +
      "$p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; if ($p) { " +
      "'{0}\t{1}\t{2}\t{3}\t{4}' -f $_.ProcessId, $_.ParentProcessId, $p.TotalProcessorTime.TotalSeconds, ($p.WorkingSet64/1MB), $_.CommandLine } }";
    const text = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', maxBuffer: 16 << 20 });
    rows = text.split(/\r?\n/).filter(Boolean).map((l) => {
      const [pid, ppid, cpu, rss, ...cmd] = l.split('\t');
      return { pid: Number(pid), ppid: Number(ppid), cpuS: Number(cpu.replace(',', '.')), rssMb: Number(rss.replace(',', '.')), cmd: cmd.join('\t') };
    });
  } else {
    const text = execFileSync('ps', ['-eo', 'pid=,ppid=,cputimes=,rss=,args='], { encoding: 'utf8', maxBuffer: 16 << 20 });
    rows = text.split('\n').filter(Boolean).map((l) => {
      const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);
      return m
        ? { pid: Number(m[1]), ppid: Number(m[2]), cpuS: Number(m[3]), rssMb: Number(m[4]) / 1024, cmd: m[5] }
        : { pid: 0, ppid: 0, cpuS: 0, rssMb: 0, cmd: '' };
    });
  }
  // a process counts for a service when it or one of its parents matches (uvicorn --workers children, the
  // Windows venv launcher's real python.exe), but only once
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const owner = (r: (typeof rows)[number]): string | null => {
    for (let cur: (typeof rows)[number] | undefined = r, hops = 0; cur && hops < 6; cur = byPid.get(cur.ppid), hops++) {
      for (const [k, re] of Object.entries(patterns)) if (re.test(cur.cmd)) return k;
    }
    return null;
  };
  for (const r of rows) {
    const k = owner(r);
    if (k) {
      out[k].cpuS += r.cpuS;
      out[k].rssMb += r.rssMb;
    }
  }
  return out;
}

function sampleDocker(): { cpuPct: number; memMb: number } | null {
  try {
    const t = execFileSync('docker', ['stats', '--no-stream', '--format', '{{.CPUPerc}}\t{{.MemUsage}}', DB_CONTAINER], { encoding: 'utf8' });
    const [cpu, mem] = t.trim().split('\t');
    const m = mem.match(/([\d.]+)\s*(KiB|MiB|GiB)/);
    const mult = m ? { KiB: 1 / 1024, MiB: 1, GiB: 1024 }[m[2] as 'KiB' | 'MiB' | 'GiB'] : 0;
    return { cpuPct: parseFloat(cpu), memMb: m ? Number(m[1]) * mult : NaN };
  } catch {
    return null;
  }
}

async function apiLatencyMs(n = 10): Promise<number> {
  const times: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    await api('/fleet');
    times.push(performance.now() - t);
  }
  return median(times);
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : NaN;
}
function pct(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] : NaN;
}

// pg is the backend's dependency: load it from the folder the script runs in (backend/), with DATABASE_URL.
interface PgClient {
  connect(): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<void>;
}
async function db(): Promise<PgClient> {
  const { Client } = createRequire(resolve(process.cwd(), 'package.json'))('pg') as { Client: new (o: { connectionString?: string }) => PgClient };
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  return c;
}

// ---- main ------------------------------------------------------------------------------------

interface StepResult {
  n: number;
  scored: number;
  readingsPerS: number;
  expectedPerS: number;
  healthPerS: number;
  lagMedianS: number;
  lagP95S: number;
  apiMs: number;
  dbMbPerHour: number;
  cpu: Record<string, number>;
  rss: Record<string, number>;
  pg: { cpuPct: number; memMb: number } | null;
}

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL) throw new Error('set DATABASE_URL to the same (test) database the backend uses');
  if (process.env.PT_PASSWORD) {
    const r = await fetch(API + '/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: process.env.PT_USER ?? 'admin', password: process.env.PT_PASSWORD }),
    });
    const b = (await r.json()) as { token?: string };
    if (!b.token) throw new Error(`login failed: ${r.status}`);
    AUTH = { Authorization: `Bearer ${b.token}` };
  }
  const pg = await db();
  const patterns: Record<string, RegExp> = {
    backend: new RegExp(arg('backend-match', 'backend[\\\\/]src[\\\\/]index\\.ts'), 'i'),
    scorer: new RegExp(arg('scorer-match', 'uvicorn.*--port 8010'), 'i'),
    simulator: new RegExp(arg('sim-match', 'simulator[\\\\/]src[\\\\/]server\\.ts'), 'i'),
  };

  // connection to the load-test simulator
  const conns = await api<{ id: number; name: string }[]>('/connections');
  const conn =
    conns.find((c) => c.name === 'Load test simulator') ??
    (await api<{ id: number }>('/connections', { method: 'POST', body: JSON.stringify({ name: 'Load test simulator', kind: 'opcua', config: { endpoint: ENDPOINT } }) }));
  const profiles = await api<{ id: string; sensors: { address: Record<string, unknown> }[] }[]>('/profiles');
  const pump = profiles.find((p) => p.id === 'pump');
  if (!pump) throw new Error('pump profile not found');

  const results: StepResult[] = [];
  for (const n of STEPS) {
    const existing = new Map((await api<{ id: number; name: string }[]>('/machines')).map((m) => [m.name, m.id]));
    let added = 0;
    for (let i = 1; i <= n; i++) {
      const nm = name(i);
      if (existing.has(nm)) continue;
      const m = await api<{ id: number }>('/machines', {
        method: 'POST',
        body: JSON.stringify({
          name: nm,
          location: 'Load test',
          profile: 'pump',
          connectionId: conn.id,
          simulated: false, // the pumps already exist in the simulator's machines file: plain OPC UA machines
          opcPrefix: nm,
          sensors: pump.sensors.map((s, k) => ({
            ...s,
            address: Object.fromEntries(Object.entries(s.address).map(([a, v]) => [a, typeof v === 'string' ? v.replace('{prefix}', nm) : v])),
            sort: k,
          })),
        }),
      });
      existing.set(nm, m.id);
      added++;
    }
    const ids = Array.from({ length: n }, (_, i) => existing.get(name(i + 1))!);
    log(`step ${n}: ${added} pumps added, warming up ${WARMUP_S} s`);
    await sleep(WARMUP_S * 1000);

    const size0 = Number((await pg.query('SELECT pg_database_size(current_database()) AS b')).rows[0].b);
    const p0 = sampleProcs(patterns);
    const from = new Date();
    log(`step ${n}: measuring ${WINDOW_S} s`);
    await sleep(WINDOW_S * 1000);
    const to = new Date();
    const p1 = sampleProcs(patterns);
    const dockerNow = sampleDocker();
    const size1 = Number((await pg.query('SELECT pg_database_size(current_database()) AS b')).rows[0].b);
    const apiMs = await apiLatencyMs();

    const q = (sql: string) => pg.query(sql, [ids, from, to]);
    const readings = Number((await q('SELECT count(*) AS n FROM readings WHERE machine_id = ANY($1) AND ts >= $2 AND ts < $3')).rows[0].n);
    const health = Number((await q('SELECT count(*) AS n FROM health_scores WHERE machine_id = ANY($1) AND ts >= $2 AND ts < $3')).rows[0].n);
    const newest = (await pg.query('SELECT machine_id, max(ts) AS ts FROM health_scores WHERE machine_id = ANY($1) GROUP BY 1', [ids]))
      .rows as unknown as { machine_id: number; ts: Date }[];
    const now = Date.now();
    const lags = ids.map((id) => {
      const r = newest.find((x) => x.machine_id === id);
      return r ? (now - new Date(r.ts).getTime()) / 1000 : Infinity;
    });
    const scored = lags.filter((l) => l < WINDOW_S).length;
    const wall = (to.getTime() - from.getTime()) / 1000;
    const r: StepResult = {
      n,
      scored,
      readingsPerS: readings / wall,
      expectedPerS: n,
      healthPerS: health / wall,
      lagMedianS: median(lags),
      lagP95S: pct(lags, 95),
      apiMs,
      dbMbPerHour: ((size1 - size0) / 1048576) * (3600 / wall),
      cpu: Object.fromEntries(Object.keys(patterns).map((k) => [k, ((p1[k].cpuS - p0[k].cpuS) / wall) * 100])),
      rss: Object.fromEntries(Object.keys(patterns).map((k) => [k, p1[k].rssMb])),
      pg: dockerNow,
    };
    results.push(r);
    log(
      `step ${n}: readings ${r.readingsPerS.toFixed(1)}/s (expected ${n}), health ${r.healthPerS.toFixed(1)}/s, ` +
        `scored ${scored}/${n}, lag median ${r.lagMedianS.toFixed(1)} s p95 ${r.lagP95S.toFixed(1)} s, API ${apiMs.toFixed(0)} ms, ` +
        `CPU ${Object.entries(r.cpu).map(([k, v]) => `${k} ${v.toFixed(0)} %`).join(', ')}`,
    );
    writeResults(results);
  }

  if (process.argv.includes('--cleanup')) {
    const all = await api<{ id: number; name: string }[]>('/machines');
    for (const m of all.filter((x) => /^LT\d{3}$/.test(x.name))) await api(`/machines/${m.id}`, { method: 'DELETE' });
    log('cleanup: LT machines deleted');
  }
  await pg.end();
}

function writeResults(results: StepResult[]): void {
  const f = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '–');
  const lines = [
    '# Load test results',
    '',
    `${new Date().toISOString()} · ${process.platform} · window ${WINDOW_S} s per step after ${WARMUP_S} s warm-up · scoring every ` +
      `${process.env.SCORE_INTERVAL_MS ?? 5000} ms (backend setting) · CPU in % of one core.`,
    '',
    '| Pumps | Readings stored /s (expected) | Health rows /s | Machines scored | Scoring lag median / p95 (s) | GET /fleet (ms) | DB growth (MB/h) | Backend CPU / RAM | Scorer CPU / RAM | Simulator CPU / RAM | Postgres CPU / RAM |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
    ...results.map(
      (r) =>
        `| ${r.n} | ${f(r.readingsPerS)} (${r.expectedPerS}) | ${f(r.healthPerS)} | ${r.scored}/${r.n} | ${f(r.lagMedianS)} / ${f(r.lagP95S)} | ${f(r.apiMs, 0)} | ` +
        `${f(r.dbMbPerHour, 0)} | ${f(r.cpu.backend, 0)} % / ${f(r.rss.backend, 0)} MB | ${f(r.cpu.scorer, 0)} % / ${f(r.rss.scorer, 0)} MB | ` +
        `${f(r.cpu.simulator, 0)} % / ${f(r.rss.simulator, 0)} MB | ${r.pg ? `${f(r.pg.cpuPct, 0)} % / ${f(r.pg.memMb, 0)} MB` : '–'} |`,
    ),
    '',
  ];
  writeFileSync(OUT, lines.join('\n'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
