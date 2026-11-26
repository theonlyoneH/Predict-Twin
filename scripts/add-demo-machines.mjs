// Adds the demo machines through the REST API (the same calls the "Add machine" wizard makes):
//   PI1    Raspberry Pi 4B      -> simulated Pi agent  opc.tcp://localhost:4842   (npm --prefix pi-agent run simulate)
//   VIB1   ifm AL1342 (Modbus)  -> ifm emulator        localhost:5020             (npm --prefix simulator run sim:ifm)
//   IOT1   ifm IoT Core (JSON)  -> ifm emulator        http://localhost:8081
// Usage: node scripts/add-demo-machines.mjs [backendUrl]      (skips machines that already exist)
const BASE = (process.argv[2] ?? process.env.BACKEND_URL ?? 'http://localhost:4000').replace(/\/$/, '') + '/api';

async function api(path, init = {}) {
  const res = await fetch(BASE + path, { ...init, headers: { 'Content-Type': 'application/json' } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path}: ${res.status} ${body.error ?? JSON.stringify(body)}`);
  return body;
}

function sensorsFrom(profile, prefix) {
  return profile.sensors.map((s, i) => ({
    ...s,
    address: Object.fromEntries(Object.entries(s.address).map(([k, v]) => [k, typeof v === 'string' ? v.replace('{prefix}', prefix) : v])),
    sort: i,
  }));
}

async function connection(name, kind, config) {
  const all = await api('/connections');
  return all.find((c) => c.name === name) ?? api('/connections', { method: 'POST', body: JSON.stringify({ name, kind, config }) });
}

const profiles = await api('/profiles');
const machines = await api('/machines');
const p = (id) => profiles.find((x) => x.id === id);

const demo = [
  {
    name: 'PI1',
    location: 'Lab bench (simulated Pi)',
    profile: 'raspberry-pi-4b',
    simulated: true,
    opcPrefix: 'PI1',
    conn: ['Pi agent (simulated)', 'opcua', { endpoint: 'opc.tcp://localhost:4842/UA/PredictTwin' }],
  },
  { name: 'VIB1', location: 'Line C – Fan 1 (AL1342 port 1+2)', profile: 'ifm-al1342', conn: ['ifm AL1342 emulator', 'modbus', { host: '127.0.0.1', port: 5020, unitId: 1, pollMs: 1000 }] },
  { name: 'IOT1', location: 'Line C – Fan 2 (IoT Core)', profile: 'ifm-iotcore', conn: ['ifm IoT Core emulator', 'iotcore', { baseUrl: 'http://127.0.0.1:8081', pollMs: 1000 }] },
];

for (const d of demo) {
  if (machines.some((m) => m.name === d.name)) {
    console.log(`${d.name}: exists, skipped`);
    continue;
  }
  const c = await connection(...d.conn);
  const m = await api('/machines', {
    method: 'POST',
    body: JSON.stringify({
      name: d.name,
      location: d.location,
      profile: d.profile,
      connectionId: c.id,
      simulated: !!d.simulated,
      opcPrefix: d.opcPrefix ?? null,
      sensors: sensorsFrom(p(d.profile), d.opcPrefix ?? ''),
    }),
  });
  console.log(`${d.name}: created (id ${m.id}, ${m.sensors.length} sensors, connection "${c.name}")`);
}
