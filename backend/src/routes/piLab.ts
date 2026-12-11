/**
 * /api/pi-lab (branch test/pi-lab): one Raspberry Pi 4B over MQTT, scored by the real model (Isolation Forest).
 *
 *   GET  /api/pi-lab/mqtt    connection status, topics with their last message, latest Pi state, recent samples
 *   PUT  /api/pi-lab/mqtt    { url, username?, password?, topics: [{ topic, role }] }  (re)connect; url '' disconnects
 *   POST /api/pi-lab/score   { machine?, readings: [{ ts, cpu_temp, cpu_load, cpu_freq, load_1m?, load_5m? }] }
 *   POST /api/pi-lab/baseline { action: 'start' | 'stop' | 'clear' }   record healthy samples from MQTT (up to 2 h)
 *   POST /api/pi-lab/train    train this Pi's own model on the recorded baseline (scorer /train, saved as PILAB-<host>)
 *
 * Own model: the fleet's Pi model may have been trained on another Pi (with a fan). Recording this Pi's normal
 * running (e.g. pi-agent/baseline.sh, no fan, case as used) and training on it makes "normal" mean *this* Pi.
 *
 * Topic roles:
 *   state     JSON from pi-agent's publisher (npm run mqtt): cpu_temp, cpu_load, cpu_freq, load_1m, ifaces, usb, procs, …
 *   cpu_temp | cpu_load | cpu_freq   one number per message (plain "61.2" or {"value": 61.2})
 *   display   shown on the page only
 * Wildcards (+, #) are allowed. A sample (one row for the model) is taken every second from the latest values.
 * One Pi only: the first host that sends a state message is locked in until the next (re)connect; state from other
 * hosts is ignored, and so are number topics whose path names an ignored host.
 * Config is kept in memory (PI_LAB_MQTT_URL / PI_LAB_MQTT_TOPIC give a start-up default). Nothing is stored in the DB.
 */
import express, { type Router } from 'express';
import mqtt, { type MqttClient } from 'mqtt';
import { config } from '../config';
import { wrap } from './util';

const PROFILE = 'raspberry-pi-4b';
const FEATURES = ['cpu_temp', 'load_1m', 'load_5m', 'cpu_load', 'cpu_freq'];
const MAX_ROWS = 2000;
const MAX_SAMPLES = 900; // 15 min at 1 Hz (sent to the page)
const MAX_BASELINE = 7200; // 2 h at 1 Hz
const MIN_TRAIN = 300; // the scorer's minimum
const RESIDUAL = { target: 'cpu_temp', inputs: ['load_1m', 'load_5m', 'cpu_load', 'cpu_freq'], name: 'temp_excess' };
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

export class PiLabMqtt {
  cfg: MqttCfg = { url: '', username: '', password: '', topics: [] };
  private client: MqttClient | null = null;
  status: 'off' | 'connecting' | 'connected' | 'error' = 'off';
  error: string | null = null;
  seen = new Map<string, Seen>();
  state: Record<string, unknown> | null = null;
  stateAt: string | null = null;
  private latest: Partial<Record<'cpu_temp' | 'cpu_load' | 'cpu_freq' | 'load_1m' | 'load_5m', { v: number; at: number }>> = {};
  samples: Sample[] = [];
  /** The one Pi this page follows (host from its state messages). */
  lockedHost: string | null = null;
  ignoredHosts = new Set<string>();
  baseline: Sample[] = [];
  recording = false;
  recordingSince: string | null = null;
  /** This Pi's own model in the scorer (PILAB-<host>), once trained. */
  model: { name: string; version: string; rows: number; trainedAt: string; report: unknown } | null = null;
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
    this.lockedHost = null;
    this.ignoredHosts.clear();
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
      console.log(`[pi-lab] connected to ${cfg.url}, subscribing ${filters.join(', ') || '(no topics)'}`);
      if (filters.length) client.subscribe(filters, (err) => err && (this.error = `subscribe: ${err.message}`) && console.warn(`[pi-lab] ${this.error}`));
    });
    client.on('reconnect', () => (this.status = 'connecting'));
    client.on('close', () => this.status !== 'off' && (this.status = 'connecting'));
    client.on('error', (err) => {
      console.warn(`[pi-lab] ${cfg.url}: ${err.message}`);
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
      let parsed: Record<string, unknown> | null = null;
      if (t.role === 'state') {
        try {
          const j = JSON.parse(payload) as unknown;
          if (j && typeof j === 'object' && !Array.isArray(j)) parsed = j as Record<string, unknown>;
        } catch {
          /* not JSON: shown as received */
        }
        const host = typeof parsed?.host === 'string' && parsed.host ? parsed.host : topic;
        if (parsed && this.lockedHost == null) this.lockedHost = host;
        if (parsed && host !== this.lockedHost) {
          if (!this.ignoredHosts.has(host)) console.log(`[pi-lab] ignoring state from ${host} (following ${this.lockedHost})`);
          this.ignoredHosts.add(host);
          continue;
        }
      } else if (topic.split('/').some((seg) => this.ignoredHosts.has(seg))) continue;
      const key = `${t.role}|${topic}`;
      const prev = this.seen.get(key);
      if (!prev) console.log(`[pi-lab] first message on ${topic} (${t.role}, ${payload.length} bytes)`);
      this.seen.set(key, { topic, role: t.role, payload: payload.slice(0, 2000), at: at.toISOString(), count: (prev?.count ?? 0) + 1 });
      if (t.role === 'state') {
        if (parsed) {
          this.state = parsed;
          this.stateAt = at.toISOString();
          for (const k of ['cpu_temp', 'cpu_load', 'cpu_freq', 'load_1m', 'load_5m'] as const) {
            const v = finite(parsed[k]);
            if (v != null) this.latest[k] = { v, at: at.getTime() };
          }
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
    const row = { ts: new Date(now).toISOString(), cpu_temp: temp, cpu_load: load, cpu_freq: freq, load_1m: fresh('load_1m'), load_5m: fresh('load_5m') };
    this.samples.push(row);
    if (this.samples.length > MAX_SAMPLES) this.samples.splice(0, this.samples.length - MAX_SAMPLES);
    if (this.recording) {
      this.baseline.push(row);
      if (this.baseline.length > MAX_BASELINE) this.baseline.splice(0, this.baseline.length - MAX_BASELINE);
    }
  }

  view() {
    return {
      url: this.cfg.url,
      username: this.cfg.username,
      hasPassword: !!this.cfg.password,
      topics: this.cfg.topics,
      lockedHost: this.lockedHost,
      ignoredHosts: [...this.ignoredHosts],
      status: this.status,
      error: this.error,
      seen: [...this.seen.values()].sort((a, b) => a.topic.localeCompare(b.topic)),
      state: this.state,
      stateAt: this.stateAt,
      samples: this.samples,
      baseline: {
        recording: this.recording,
        since: this.recordingSince,
        rows: this.baseline.length,
        minRows: MIN_TRAIN,
        tempRange: this.baseline.length ? [Math.min(...this.baseline.map((b) => b.cpu_temp)), Math.max(...this.baseline.map((b) => b.cpu_temp))] : null,
        loadRange: this.baseline.length ? [Math.min(...this.baseline.map((b) => b.cpu_load)), Math.max(...this.baseline.map((b) => b.cpu_load))] : null,
      },
      model: this.model,
    };
  }
}

const lab = new PiLabMqtt();

/** After a backend restart: take back this Pi's own model if the scorer has one (newest PILAB-*). */
async function discoverModel(): Promise<void> {
  try {
    const h = (await (await fetch(`${config.scorerUrl}/health`)).json()) as { models?: { path: string; version: string; trained_at: string }[] };
    const own = (h.models ?? []).filter((m) => /^PILAB-.*\.joblib$/.test(m.path)).sort((a, b) => b.trained_at.localeCompare(a.trained_at))[0];
    if (own && !lab.model) lab.model = { name: own.path.replace(/\.joblib$/, ''), version: own.version, rows: 0, trainedAt: own.trained_at, report: null };
  } catch {
    /* scorer not up yet: scoring falls back to the fleet's Pi model */
  }
}

export function piLabRouter(): Router {
  const r = express.Router();
  void discoverModel();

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
      console.log(`[pi-lab] settings: ${url || '(disconnect)'} topics ${topics.map((t) => `${t.topic}=${t.role}`).join(', ') || '(none)'}`);
      lab.apply({ url, username, password, topics });
      res.json(lab.view());
    }),
  );

  r.post(
    '/baseline',
    wrap(async (req, res) => {
      const action = (req.body as { action?: unknown } | undefined)?.action;
      if (action === 'start') {
        lab.recording = true;
        lab.recordingSince ??= new Date().toISOString();
      } else if (action === 'stop') lab.recording = false;
      else if (action === 'clear') {
        lab.recording = false;
        lab.recordingSince = null;
        lab.baseline = [];
      } else {
        res.status(400).json({ error: "action: 'start', 'stop' or 'clear'" });
        return;
      }
      res.json(lab.view());
    }),
  );

  r.post(
    '/train',
    wrap(async (_req, res) => {
      const rows = lab.baseline;
      if (rows.length < MIN_TRAIN) {
        res.status(400).json({ error: `only ${rows.length} baseline samples; record at least ${MIN_TRAIN} (5 minutes), ideally 30-60 minutes across all loads` });
        return;
      }
      const host = String((lab.state?.host as string | undefined) ?? 'pi').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 30) || 'pi';
      const name = `PILAB-${host}`;
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 120_000);
      try {
        const out = await fetch(`${config.scorerUrl}/train`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            machine: name,
            features: FEATURES,
            residual: RESIDUAL,
            readings: rows.map((r) => {
              const la = (r.cpu_load / 100) * 4;
              return { ts: r.ts, cpu_temp: r.cpu_temp, cpu_load: r.cpu_load, cpu_freq: r.cpu_freq, load_1m: r.load_1m ?? la, load_5m: r.load_5m ?? la };
            }),
          }),
          signal: ctrl.signal,
        });
        const json = (await out.json().catch(() => ({}))) as Record<string, unknown>;
        if (!out.ok) {
          res.status(502).json({ error: `training failed: ${JSON.stringify(json.detail ?? json)}` });
          return;
        }
        lab.recording = false;
        lab.model = { name, version: String(json.model_version ?? ''), rows: rows.length, trainedAt: new Date().toISOString(), report: json.report ?? null };
        res.json(lab.view());
      } catch (err) {
        res.status(503).json({ error: `scorer unreachable: ${(err as Error).message}` });
      } finally {
        clearTimeout(t);
      }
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
      const machine = lab.model?.name ?? (typeof body.machine === 'string' && body.machine.length <= 100 ? body.machine : undefined);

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
