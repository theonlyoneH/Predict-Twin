/**
 * End-to-end smoke test against a running stack (`npm run dev`).
 *
 *   npm run smoke                      # machine M1, backend http://localhost:4000
 *   MACHINE=M2 BACKEND_URL=... npm run smoke
 *
 * 1. Reset the machine, wait for fresh scores: health >= 90 and no open AI alerts.
 * 2. Degrade at demo speed: an AI alert (AI_EARLY_WARNING or AI_HEALTH_LOW) must be
 *    raised BEFORE any plant-threshold (TH_*) alert.
 * 3. After failure: health < 40 and AI_HEALTH_CRITICAL open.
 * 4. Reset: within 60 s health >= 85 and every alert of the machine resolved.
 * Prints a timing summary; exit code 0 = pass, 1 = fail.
 */
const BASE = (process.env.BACKEND_URL ?? 'http://localhost:4000').replace(/\/$/, '');
const MACHINE = process.env.MACHINE ?? 'M1';
const DEMO_SPEED = (180 * 24 * 3600) / 300;

interface Alert {
  id: number;
  ruleId: string;
  source: string;
  status: string;
  raisedAt: string;
}
interface Health {
  ts: string;
  healthPct: number | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const el = () => `${((Date.now() - t0) / 1000).toFixed(0).padStart(4)} s`;
const log = (m: string) => console.log(`[smoke ${el()}] ${m}`);

// With auth on, sign in with PT_USER (default admin) / PT_PASSWORD.
let AUTH: Record<string, string> = {};
async function login(): Promise<void> {
  if (!process.env.PT_PASSWORD) return;
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: process.env.PT_USER ?? 'admin', password: process.env.PT_PASSWORD }),
  });
  const b = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
  if (!res.ok || !b.token) throw new Error(`login failed: ${res.status} ${b.error ?? ''}`);
  AUTH = { Authorization: `Bearer ${b.token}` };
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + path, { ...init, headers: { 'Content-Type': 'application/json', ...AUTH } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${path}: ${res.status} ${JSON.stringify(body)}`);
  return body as T;
}

async function latestHealth(id: number): Promise<Health | null> {
  try {
    return await api<Health>(`/api/machines/${id}/health/latest`);
  } catch {
    return null;
  }
}

async function openAlerts(id: number): Promise<Alert[]> {
  return api<Alert[]>(`/api/alerts?status=active,acknowledged&machineId=${id}`);
}

async function waitFor<T>(what: string, timeoutMs: number, fn: () => Promise<T | null | undefined | false>): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(1000);
  }
  throw new Error(`timeout after ${timeoutMs / 1000} s waiting for ${what}`);
}

/** Health newer than `afterMs` (so smoothing has only seen post-reset data). */
async function freshHealth(id: number, afterMs: number, pred: (h: number) => boolean, what: string, timeoutMs: number) {
  return waitFor(what, timeoutMs, async () => {
    const h = await latestHealth(id);
    return h && Date.parse(h.ts) > afterMs && h.healthPct != null && pred(h.healthPct) ? h : null;
  });
}

async function main() {
  await login();
  const fleet = await api<{ id: number; name: string; available: boolean }[]>('/api/fleet');
  const m = fleet.find((x) => x.name === MACHINE);
  if (!m) throw new Error(`machine ${MACHINE} not found`);
  if (!m.available) throw new Error(`machine ${MACHINE} is not available`);
  const status = await api<{ scorer: string }>('/api/status');
  log(`machine ${MACHINE} (id ${m.id}), scorer ${status.scorer}`);

  // 1 ---------------------------------------------------------------------------
  await api(`/api/machines/${m.id}/reset`, { method: 'POST' });
  await api(`/api/machines/${m.id}/mode`, { method: 'POST', body: JSON.stringify({ mode: 'normal' }) });
  const reset1 = Date.now();
  log('reset; waiting for post-reset health >= 90');
  const h1 = await freshHealth(m.id, reset1 + 30_000, (h) => h >= 90, 'health >= 90 after reset', 90_000);
  const ai1 = (await openAlerts(m.id)).filter((a) => a.source === 'ai');
  if (ai1.length) throw new Error(`open AI alerts after reset: ${ai1.map((a) => a.ruleId).join(', ')}`);
  log(`step 1 ok: health ${h1.healthPct!.toFixed(1)} %, no open AI alerts`);

  // 2 ---------------------------------------------------------------------------
  await api(`/api/machines/${m.id}/speed`, { method: 'POST', body: JSON.stringify({ speedFactor: DEMO_SPEED }) });
  await api(`/api/machines/${m.id}/mode`, { method: 'POST', body: JSON.stringify({ mode: 'degrading' }) });
  const degradeAt = Date.now();
  log('degrading at demo speed');

  let firstAi: Alert | null = null;
  let firstTh: Alert | null = null;
  await waitFor('machine to fail', 12 * 60_000, async () => {
    const seen = await api<Alert[]>(`/api/machines/${m.id}/alerts?from=${new Date(degradeAt - 1000).toISOString()}`);
    for (const a of seen) {
      if (!firstAi && (a.ruleId === 'AI_EARLY_WARNING' || a.ruleId === 'AI_HEALTH_LOW')) {
        firstAi = a;
        log(`AI alert ${a.ruleId} raised`);
      }
      if (!firstTh && a.ruleId.startsWith('TH_')) {
        firstTh = a;
        log(`threshold alert ${a.ruleId} raised`);
      }
    }
    const st = await api<{ machines: { machineId: number; mode: string }[] }>('/api/status');
    return st.machines.find((x) => x.machineId === m.id)?.mode === 'failed';
  });
  const failedAt = Date.now();
  log('machine failed');
  if (!firstAi) throw new Error('no AI alert was raised before failure');
  const ai = firstAi as Alert;
  const th = firstTh as Alert | null;
  if (th && Date.parse(th.raisedAt) <= Date.parse(ai.raisedAt)) {
    throw new Error(`threshold alert ${th.ruleId} came before the AI alert ${ai.ruleId}`);
  }

  // 3 ---------------------------------------------------------------------------
  const h3 = await freshHealth(m.id, failedAt, (h) => h < 40, 'health < 40 after failure', 60_000);
  await waitFor('AI_HEALTH_CRITICAL open', 60_000, async () => (await openAlerts(m.id)).some((a) => a.ruleId === 'AI_HEALTH_CRITICAL'));
  log(`step 3 ok: health ${h3.healthPct!.toFixed(1)} %, AI_HEALTH_CRITICAL open`);

  // 4 ---------------------------------------------------------------------------
  await api(`/api/machines/${m.id}/reset`, { method: 'POST' });
  const reset2 = Date.now();
  const h4 = await freshHealth(m.id, reset2 + 25_000, (h) => h >= 85, 'health >= 85 after reset', 60_000);
  const left = await openAlerts(m.id);
  if (left.length) throw new Error(`alerts still open after reset: ${left.map((a) => a.ruleId).join(', ')}`);
  log(`step 4 ok: health ${h4.healthPct!.toFixed(1)} % ${((Date.now() - reset2) / 1000).toFixed(0)} s after reset, all alerts resolved`);

  const aiT = (Date.parse(ai.raisedAt) - degradeAt) / 1000;
  const thT = th ? (Date.parse(th.raisedAt) - degradeAt) / 1000 : null;
  const failT = (failedAt - degradeAt) / 1000;
  const days = (s: number) => ((s * DEMO_SPEED) / 86400).toFixed(0);
  console.log('\n=== smoke test PASSED ===');
  console.log(`AI alert (${ai.ruleId})       t = ${aiT.toFixed(0)} s after degrading started`);
  console.log(`first threshold alert ${th ? `(${th.ruleId})` : '(none before failure)'} t = ${thT == null ? '—' : thT.toFixed(0) + ' s'}`);
  console.log(`failure                         t = ${failT.toFixed(0)} s`);
  console.log(`lead of AI over threshold: ${thT == null ? 'n/a' : `${(thT - aiT).toFixed(0)} s demo time ≈ ${days(thT - aiT)} days at real speed`}`);
  console.log(`AI warning before failure: ${(failT - aiT).toFixed(0)} s ≈ ${days(failT - aiT)} days at real speed`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(`\n=== smoke test FAILED: ${(err as Error).message}`);
    process.exit(1);
  },
);
