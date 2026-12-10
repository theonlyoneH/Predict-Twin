/**
 * /api/pi-lab (branch test/pi-lab): one Raspberry Pi 4B over MQTT, scored by the real model (Isolation Forest).
 *
 *   GET  /api/pi-lab/mqtt    connection status, topics with their last message, latest Pi state, recent samples
 *   PUT  /api/pi-lab/mqtt    { url, username?, password?, topics: [{ topic, role }] }  (re)connect; url '' disconnects
 *   POST /api/pi-lab/score   { machine?, readings: [{ ts, cpu_temp, cpu_load, cpu_freq, load_1m?, load_5m? }] }
 *
 * Topic roles:
 *   state     JSON from pi-agent's publisher (npm run mqtt): cpu_temp, cpu_load, cpu_freq, load_1m, ifaces, usb, procs, …
 *   cpu_temp | cpu_load | cpu_freq   one number per message (plain "61.2" or {"value": 61.2})
 *   display   shown on the page only
 * Wildcards (+, #) are allowed. A sample (one row for the model) is taken every second from the latest values.
 * Config is kept in memory (PI_LAB_MQTT_URL / PI_LAB_MQTT_TOPIC give a start-up default). Nothing is stored in the DB.
 */
import express, { type Router } from 'express';
import mqtt, { type MqttClient } from 'mqtt';
import { config } from '../config';
import { wrap } from './util';

const PROFILE = 'raspberry-pi-4b';
const FEATURES = ['cpu_temp', 'load_1m', 'load_5m', 'cpu_load', 'cpu_freq'];
const MAX_ROWS = 2000;
const MAX_SAMPLES = 900; // 15 min at 1 Hz
const ROLES = ['state', 'cpu_temp', 'cpu_load', 'cpu_freq', 'display'] as const;
type Role = (typeof ROLES)[number];

interface TopicCfg { topic: string; role: Role }
interface MqttCfg { url: string; username: string; password: string; topics: TopicCfg[] }
interface Seen { topic: string; role: Role; payload: string; at: string; count: number }
interface Sample { ts: string; cpu_temp: number; cpu_load: number; cpu_freq: number; load_1m: number | null; load_5m: number | null }

const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** MQTT topic filter match (+ = one level, # = the rest). */
export function topicMatches(filter: string, topic: string): boolean {
  const f = filter.split('/');
  const t = topic.split('/');
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '#') return true;
    if (i >= t.length) return false;
    if (f[i] !== '+' && f[i] !== t[i]) return false;
  }
  return f.length === t.length;
}

function numberFrom(payload: string): number | null {
  const n = Number(payload.trim());
  if (Number.isFinite(n) && payload.trim() !== '') return n;
  try {
    const j = JSON.parse(payload) as unknown;
    if (typeof j === 'object' && j) return finite((j as Record<string, unknown>).value);
  } catch {
    /* not JSON */
  }
  return null;
}

class PiLabMqtt {
  cfg: MqttCfg = { url: '', username: '', password: '', topics: [] };
  private client: MqttClient | null = null;
  status: 'off' | 'connecting' | 'connected' | 'error' = 'off';
  error: string | null = null;
  seen = new Map<string, Seen>();
  state: Record<string, unknown> | null = null;
  stateAt: string | null = null;
  private latest: Partial<Record<'cpu_temp' | 'cpu_load' | 'cpu_freq' | 'load_1m' | 'load_5m', { v: number; at: number }>> = {};
  samples: Sample[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor() {
    const url = process.env.PI_LAB_MQTT_URL;
    if (url) this.apply({ url, username: process.env.PI_LAB_MQTT_USER ?? '', password: process.env.PI_LAB_MQTT_PASSWORD ?? '', topics: [{ topic: process.env.PI_LAB_MQTT_TOPIC ?? 'pi/+/state', role: 'state' }] });
  }

  apply(cfg: MqttCfg): void {
    this.stop();
    this.cfg = cfg;
    this.seen.clear();
    this.state = null;
    this.stateAt = null;
    this.latest = {};
    this.samples = [];
    if (!cfg.url) return;
    this.status = 'connecting';
    this.error = null;
    const client = mqtt.connect(cfg.url, {
      username: cfg.username || undefined,
      password: cfg.password || undefined,
      reconnectPeriod: 3000,
      connectTimeout: 5000,
      clientId: `predict-twin-pi-lab-${Math.random().toString(16).slice(2, 8)}`,
    });
    this.client = client;
    client.on('connect', () => {
      this.status = 'connected';
      this.error = null;
      const filters = [...new Set(cfg.topics.map((t) => t.topic))];
      if (filters.length) client.subscribe(filters, (err) => err && (this.error = `subscribe: ${err.message}`));
    });
    client.on('reconnect', () => (this.status = 'connecting'));
    client.on('close', () => this.status !== 'off' && (this.status = 'connecting'));
    client.on('error', (err) => {
      this.status = 'error';
      this.error = err.message;
    });
    client.on('message', (topic, buf) => this.onMessage(topic, buf.toString('utf8')));
    this.timer = setInterval(() => this.sample(), 1000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.client?.end(true);
    this.client = null;
    this.status = 'off';
  }

  private onMessage(topic: string, payload: string): void {
    const at = new Date();
    for (const t of this.cfg.topics) {
      if (!topicMatches(t.topic, topic)) continue;
      const key = `${t.role}|${topic}`;
      const prev = this.seen.get(key);
      this.seen.set(key, { topic, role: t.role, payload: payload.slice(0, 2000), at: at.toISOString(), count: (prev?.count ?? 0) + 1 });
      if (t.role === 'state') {
        try {
          const j = JSON.parse(payload) as Record<string, unknown>;
          if (j && typeof j === 'object') {
            this.state = j;
            this.stateAt = at.toISOString();
            for (const k of ['cpu_temp', 'cpu_load', 'cpu_freq', 'load_1m', 'load_5m'] as const) {
              const v = finite(j[k]);
              if (v != null) this.latest[k] = { v, at: at.getTime() };
            }
          }
        } catch {
          /* not JSON: shown as received */
        }
      } else if (t.role !== 'display') {
        const v = numberFrom(payload);
        if (v != null) this.latest[t.role] = { v, at: at.getTime() };
      }
    }
  }

  /** One model row per second while temperature, load and clock are all fresh (< 5 s old). */
  private sample(): void {
    const now = Date.now();
    const fresh = (k: keyof typeof this.latest) => {
      const x = this.latest[k];
      return x && now - x.at < 5000 ? x.v : null;
    };
    const temp = fresh('cpu_temp');
    const load = fresh('cpu_load');
    const freq = fresh('cpu_freq');
    if (temp == null || load == null || freq == null) return;
    this.samples.push({ ts: new Date(now).toISOString(), cpu_temp: temp, cpu_load: load, cpu_freq: freq, load_1m: fresh('load_1m'), load_5m: fresh('load_5m') });
    if (this.samples.length > MAX_SAMPLES) this.samples.splice(0, this.samples.length - MAX_SAMPLES);
  }

  view() {
    return {
      url: this.cfg.url,
      username: this.cfg.username,
      hasPassword: !!this.cfg.password,
      topics: this.cfg.topics,
      status: this.status,
      error: this.error,
      seen: [...this.seen.values()].sort((a, b) => a.topic.localeCompare(b.topic)),
      state: this.state,
      stateAt: this.stateAt,
      samples: this.samples,
    };
  }
}

const lab = new PiLabMqtt();

export function piLabRouter(): Router {
  const r = express.Router();

  r.get('/mqtt', (_req, res) => res.json(lab.view()));

  r.put(
    '/mqtt',
    wrap(async (req, res) => {
      const b = (req.body ?? {}) as { url?: unknown; username?: unknown; password?: unknown; topics?: unknown };
      const url = typeof b.url === 'string' ? b.url.trim() : '';
      if (url && !/^(mqtts?|wss?):\/\/[^\s]+$/i.test(url)) {
        res.status(400).json({ error: 'url: mqtt://host:1883, mqtts://, ws:// or wss://' });
        return;
      }
      const topics: TopicCfg[] = [];
      for (const t of Array.isArray(b.topics) ? (b.topics as Record<string, unknown>[]) : []) {
        const topic = typeof t.topic === 'string' ? t.topic.trim() : '';
        const role = ROLES.includes(t.role as Role) ? (t.role as Role) : null;
        if (!topic || topic.length > 200 || !role) {
          res.status(400).json({ error: `each topic needs a name and a role (${ROLES.join(', ')})` });
          return;
        }
        topics.push({ topic, role });
      }
      if (topics.length > 50) {
        res.status(400).json({ error: 'at most 50 topics' });
        return;
      }
      const username = typeof b.username === 'string' ? b.username : '';
      // password left out = keep the current one
      const password = typeof b.password === 'string' ? b.password : lab.cfg.password;
      lab.apply({ url, username, password, topics });
      res.json(lab.view());
    }),
  );

  r.post(
    '/score',
    wrap(async (req, res) => {
      const body = (req.body ?? {}) as { machine?: unknown; readings?: unknown };
      const rows = Array.isArray(body.readings) ? (body.readings as Record<string, unknown>[]) : [];
      if (rows.length === 0 || rows.length > MAX_ROWS) {
        res.status(400).json({ error: `readings: 1 to ${MAX_ROWS} rows` });
        return;
      }
      const readings = [];
      for (const row of rows) {
        const ts = typeof row.ts === 'string' && !Number.isNaN(Date.parse(row.ts)) ? row.ts : null;
        const temp = finite(row.cpu_temp);
        const load = finite(row.cpu_load);
        const freq = finite(row.cpu_freq);
        if (!ts || temp == null || load == null || freq == null) {
          res.status(400).json({ error: 'each reading needs ts, cpu_temp, cpu_load and cpu_freq' });
          return;
        }
        // 4 cores: load average ≈ busy fraction × 4 when the Pi did not send it
        const la = (load / 100) * 4;
        readings.push({ ts, cpu_temp: temp, cpu_load: load, cpu_freq: freq, load_1m: finite(row.load_1m) ?? la, load_5m: finite(row.load_5m) ?? la });
      }
      const machine = typeof body.machine === 'string' && body.machine.length <= 100 ? body.machine : undefined;

      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 15_000);
      try {
        const out = await fetch(`${config.scorerUrl}/score`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ machine, profile: PROFILE, features: FEATURES, readings }),
          signal: ctrl.signal,
        });
        const json = (await out.json().catch(() => ({}))) as Record<string, unknown>;
        if (!out.ok) {
          res.status(502).json({ error: `scorer: ${String(json.detail ?? out.status)}` });
          return;
        }
        res.json(json);
      } catch (err) {
        res.status(503).json({ error: `scorer unreachable: ${(err as Error).message}` });
      } finally {
        clearTimeout(t);
      }
    }),
  );
  return r;
}
