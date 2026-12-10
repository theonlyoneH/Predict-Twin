/**
 * /api/pi-lab (branch test/pi-lab): scores hand-entered Raspberry Pi 4B test input with the real Python model.
 *
 *   POST /api/pi-lab/score  { machine?: string, readings: [{ ts, cpu_temp, cpu_load, cpu_freq, load_1m?, load_5m? }] }
 *
 * Forwards to the scorer's /score with the Pi profile's features (backend/profiles/raspberry-pi-4b.json), so the
 * scorer uses the named machine's trained model, or the profile's. Nothing is stored: the answer goes straight back.
 */
import express, { type Router } from 'express';
import { config } from '../config';
import { wrap } from './util';

const PROFILE = 'raspberry-pi-4b';
const FEATURES = ['cpu_temp', 'load_1m', 'load_5m', 'cpu_load', 'cpu_freq'];
const MAX_ROWS = 2000;

const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function piLabRouter(): Router {
  const r = express.Router();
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
        // 4 cores: load average ≈ busy fraction × 4 unless given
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
