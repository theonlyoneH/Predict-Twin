// Sets up the demo fleet through the REST API (the same calls the "Add machine" wizard makes):
//   M1      Electric motor        -> motor simulator     opc.tcp://localhost:4840   (npm --prefix simulator run dev)
//   PI1     Raspberry Pi 4B       -> simulated Pi agent  opc.tcp://localhost:4842   (npm --prefix pi-agent run simulate)
//   PCB1    Sensor PCB + sensor   -> device emulator     opc.tcp://localhost:4843   (npm --prefix simulator run sim:devices)
//   LASER1  Laser distance sensor -> device emulator     opc.tcp://localhost:4843
//   LEVEL1  Ultrasonic level      -> device emulator     opc.tcp://localhost:4843
// Removes the machines and connections of the old demo (M2, M3, VIB1, IOT1, LIDAR1, ifm emulators).
// Usage: node scripts/setup-demo.mjs [backendUrl]      (safe to run again)
// Endpoints can be overridden (Docker: the simulators run in their own containers):
//   DEMO_MOTOR_ENDPOINT, DEMO_PI_ENDPOINT, DEMO_DEVICES_ENDPOINT
const BASE = (process.argv[2] ?? process.env.BACKEND_URL ?? 'http://localhost:4000').replace(/\/$/, '') + '/api';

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

const MOTOR = process.env.DEMO_MOTOR_ENDPOINT ?? 'opc.tcp://localhost:4840/UA/PredictTwin';
const PI = process.env.DEMO_PI_ENDPOINT ?? 'opc.tcp://localhost:4842/UA/PredictTwin';
const DEVICES = process.env.DEMO_DEVICES_ENDPOINT ?? 'opc.tcp://localhost:4843/UA/PredictTwin';

/** Find a connection by name (create it if missing) and make sure its endpoint is the expected one. */
async function connection(name, kind, config) {
  const all = await api('/connections');
  const found = all.find((c) => c.name === name);
  if (!found) return api('/connections', { method: 'POST', body: JSON.stringify({ name, kind, config }) });
  if (kind === 'opcua' && found.config.endpoint !== config.endpoint) {
    console.log(`connection "${name}": endpoint ${found.config.endpoint} -> ${config.endpoint}`);
    return api(`/connections/${found.id}`, { method: 'PATCH', body: JSON.stringify({ config: { ...found.config, endpoint: config.endpoint } }) });
  }
  return found;
}

// ---- remove the old demo ---------------------------------------------------------------
const OLD_MACHINES = ['M2', 'M3', 'VIB1', 'IOT1', 'LIDAR1'];
const OLD_CONNECTIONS = ['ifm AL1342 emulator', 'ifm IoT Core emulator'];
for (const m of await api('/machines')) {
  if (!OLD_MACHINES.includes(m.name)) continue;
  await api(`/machines/${m.id}`, { method: 'DELETE' });
  console.log(`${m.name}: removed`);
}
for (const c of await api('/connections')) {
  if (!OLD_CONNECTIONS.includes(c.name)) continue;
  try {
    await api(`/connections/${c.id}`, { method: 'DELETE' });
    console.log(`connection "${c.name}": removed`);
  } catch (e) {
    console.warn(`connection "${c.name}": not removed (${e.message})`);
  }
}

// The emulator connection was called "… (PCB + LiDAR)" before the LiDAR became a laser sensor.
for (const c of await api('/connections')) {
  if (c.name === 'Device emulator (PCB + LiDAR)') {
    await api(`/connections/${c.id}`, { method: 'PATCH', body: JSON.stringify({ name: 'Device emulator (PCB + laser)' }) });
    console.log('connection renamed: Device emulator (PCB + laser)');
  }
}

// ---- the motor ---------------------------------------------------------------------------
await connection('Simulator (OPC UA)', 'opcua', { endpoint: MOTOR });
const machines = await api('/machines');
const m1 = machines.find((m) => m.name === 'M1');
if (m1 && m1.location !== 'Workshop – Drive motor') {
  await api(`/machines/${m1.id}`, { method: 'PATCH', body: JSON.stringify({ location: 'Workshop – Drive motor' }) });
  console.log('M1: renamed location');
}

// ---- Pi, PCB, laser, level ----------------------------------------------------------------------
const profiles = await api('/profiles');
const p = (id) => profiles.find((x) => x.id === id);
const devices = ['Device emulator (PCB + laser)', 'opcua', { endpoint: DEVICES }];
const demo = [
  { name: 'PI1', location: 'Lab bench – edge gateway', profile: 'raspberry-pi-4b', simulated: true, opcPrefix: 'PI1', conn: ['Pi agent (simulated)', 'opcua', { endpoint: PI }] },
  { name: 'PCB1', location: 'Lab bench – sensor board', profile: 'pcb-sensor', simulated: true, opcPrefix: 'PCB1', conn: devices },
  { name: 'LASER1', location: 'Conveyor – part position', profile: 'laser-distance', simulated: true, opcPrefix: 'LASER1', conn: devices },
  { name: 'LEVEL1', location: 'Process tank T-101', profile: 'ultrasonic-level', simulated: true, opcPrefix: 'LEVEL1', conn: devices },
];

for (const d of demo) {
  const c = await connection(...d.conn);
  if (machines.some((m) => m.name === d.name)) {
    console.log(`${d.name}: exists, skipped`);
    continue;
  }
  const m = await api('/machines', {
    method: 'POST',
    body: JSON.stringify({
      name: d.name,
      location: d.location,
      profile: d.profile,
      connectionId: c.id,
      simulated: !!d.simulated,
      opcPrefix: d.opcPrefix,
      sensors: sensorsFrom(p(d.profile), d.opcPrefix),
    }),
  });
  console.log(`${d.name}: created (id ${m.id}, ${m.sensors.length} sensors, connection "${c.name}")`);
}
console.log('\nDone. PI1, PCB1, LASER1 and LEVEL1 start in "learning" mode: after ~15-30 min of normal data, press Train model in their Settings tab.');
