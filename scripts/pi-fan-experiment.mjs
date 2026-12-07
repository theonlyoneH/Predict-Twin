// Fan-failure experiment on a Raspberry Pi machine (simulated Pi: uses its knobs; real Pi: unplug the fan
// yourself when told). Measures when the AI warning fires versus the Pi's own firmware flags.
//   node scripts/pi-fan-experiment.mjs [machineName=PI1] [backendUrl]
const NAME = process.argv[2] ?? 'PI1';
const BASE = (process.argv[3] ?? process.env.BACKEND_URL ?? 'http://localhost:4000').replace(/\/$/, '') + '/api';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// With auth on (AUTH_ADMIN_PASSWORD set on the backend), sign in with PT_USER (default admin) / PT_PASSWORD.
let AUTH = {};
if (process.env.PT_PASSWORD) {
  const r = await fetch(BASE + '/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: process.env.PT_USER ?? 'admin', password: process.env.PT_PASSWORD }),
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`login failed: ${r.status} ${b.error ?? ''}`);
  AUTH = { Authorization: `Bearer ${b.token}` };
}

async function api(path, init = {}) {
  const res = await fetch(BASE + path, { ...init, headers: { 'Content-Type': 'application/json', ...AUTH } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path}: ${res.status} ${body.error ?? ''}`);
  return body;
}

const fleet = await api('/fleet');
const m = fleet.find((x) => x.name === NAME);
if (!m) throw new Error(`machine ${NAME} not found`);
const simulated = m.simulated;
const knob = (key, value) => api(`/machines/${m.id}/knob`, { method: 'POST', body: JSON.stringify({ key, value }) });
const t0 = Date.now();
const el = () => `${((Date.now() - t0) / 1000).toFixed(0).padStart(4)} s`;
const state = async () => {
  const f = (await api('/fleet')).find((x) => x.id === m.id);
  return { h: f.latestHealth?.healthPct, ew: f.latestHealth?.earlyWarning, r: f.latestReading?.values ?? {} };
};

if (simulated) {
  await knob('fanOk', true);
  await knob('targetLoad', 100);
  console.log(`[${el()}] fan OK, load 100 %: settling 180 s`);
  await sleep(180_000);
} else {
  console.log('Real Pi: run "stress-ng --cpu 4 --timeout 30m &" on the Pi, wait 3 minutes, then press Enter to start.');
  await new Promise((r) => process.stdin.once('data', r));
}
const s0 = await state();
console.log(`[${el()}] before: health ${s0.h?.toFixed(1)} %, temp ${s0.r.cpu_temp} °C, clock ${s0.r.cpu_freq?.toFixed(0)} MHz`);

const start = new Date();
if (simulated) await knob('fanOk', false);
else console.log('>>> Unplug the fan / cover the heatsink NOW');
console.log(`[${el()}] fan failure starts`);

const firsts = {};
for (let i = 0; i < 120; i++) {
  await sleep(5000);
  const alerts = await api(`/machines/${m.id}/alerts?from=${start.toISOString()}`);
  for (const a of alerts) if (!firsts[a.ruleId]) {
    firsts[a.ruleId] = (Date.parse(a.raisedAt) - start.getTime()) / 1000;
    console.log(`[${el()}] ${a.ruleId} raised at +${firsts[a.ruleId].toFixed(0)} s: ${a.message}`);
  }
  const s = await state();
  if (i % 6 === 0) console.log(`[${el()}] health ${s.h?.toFixed(1)} %, temp ${s.r.cpu_temp} °C, clock ${s.r.cpu_freq?.toFixed(0)} MHz, soft limit ${s.r.soft_temp_limit}`);
  const ai = ['AI_EARLY_WARNING', 'AI_HEALTH_LOW'].find((k) => firsts[k] != null);
  const fw = ['TH_SOFT_TEMP_LIMIT', 'TH_THROTTLED', 'TH_CPU_TEMP'].find((k) => firsts[k] != null);
  if (ai && fw) break;
}
if (simulated) {
  await knob('fanOk', true);
  await knob('targetLoad', -1);
}
const ai = Math.min(...['AI_EARLY_WARNING', 'AI_HEALTH_LOW'].map((k) => firsts[k] ?? Infinity));
const fw = Math.min(...['TH_SOFT_TEMP_LIMIT', 'TH_THROTTLED', 'TH_CPU_TEMP'].map((k) => firsts[k] ?? Infinity));
console.log('\n=== result ===');
console.log(`AI warning:           ${Number.isFinite(ai) ? `+${ai.toFixed(0)} s` : 'none'}`);
console.log(`first firmware/limit: ${Number.isFinite(fw) ? `+${fw.toFixed(0)} s` : 'none within 10 min'}`);
if (Number.isFinite(ai) && Number.isFinite(fw)) console.log(`AI warned ${(fw - ai).toFixed(0)} s before the Pi's own protection kicked in.`);
console.log(simulated ? 'Fan restored, load back to automatic.' : 'Plug the fan back in.');
