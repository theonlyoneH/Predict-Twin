import { Router } from 'express';
import { QueryTypes } from 'sequelize';
import { Machine, sequelize } from '../models';
import type { OpcFleetClient } from '../opcClient';
import type { AlertSeverity, HealthResult, LiveReading } from '../types';
import { wrap } from './machines';

export interface FleetProviders {
  /** Latest health row per machine (null until the scorer has produced one). */
  latestHealth: (machineIds: number[]) => Promise<Map<number, HealthResult>>;
  /** Open (active + acknowledged) alerts per machine. */
  alertSummary: (machineIds: number[]) => Promise<Map<number, { count: number; highest: AlertSeverity | null }>>;
}

interface LatestRow {
  machine_id: number;
  ts: Date;
  temperature: number | null;
  vibration: number | null;
  current: number | null;
  rpm: number | null;
  quality: number;
  sim_mode: string | null;
  sim_wear: number | null;
}

async function latestReadings(ids: number[]): Promise<Map<number, LiveReading>> {
  if (!ids.length) return new Map();
  // One index probe per machine (LATERAL), fast regardless of table size.
  const rows = await sequelize.query<LatestRow>(
    `SELECT r.* FROM unnest(ARRAY[:ids]::int[]) AS m(id)
     CROSS JOIN LATERAL (
       SELECT machine_id, ts, temperature, vibration, "current", rpm, quality, sim_mode, sim_wear
       FROM sensor_readings WHERE machine_id = m.id ORDER BY ts DESC LIMIT 1
     ) r`,
    { replacements: { ids }, type: QueryTypes.SELECT },
  );
  return new Map(
    rows.map((r) => [
      r.machine_id,
      {
        machineId: r.machine_id,
        ts: new Date(r.ts).toISOString(),
        temperature: r.temperature,
        vibration: r.vibration,
        current: r.current,
        rpm: r.rpm,
        quality: r.quality,
        simMode: r.sim_mode,
        simWear: r.sim_wear,
      },
    ]),
  );
}

export function fleetRouter(fleet: OpcFleetClient, providers: FleetProviders, liveLatest: Map<number, LiveReading>): Router {
  const router = Router();
  router.get(
    '/',
    wrap(async (_req, res) => {
      const machines = await Machine.findAll({ where: { enabled: true }, order: [['id', 'ASC']] });
      const ids = machines.map((m) => m.id);
      const missing = ids.filter((id) => !liveLatest.has(id));
      const [dbLatest, health, alerts] = await Promise.all([
        latestReadings(missing),
        providers.latestHealth(ids),
        providers.alertSummary(ids),
      ]);
      res.json(
        machines.map((m) => {
          const st = fleet.getStatus(m.id);
          const a = alerts.get(m.id);
          return {
            id: m.id,
            name: m.name,
            location: m.location,
            available: !!st && st.available && st.connected,
            mode: st?.mode ?? null,
            speedFactor: st?.speedFactor ?? null,
            wear: st?.wear ?? null,
            latestReading: liveLatest.get(m.id) ?? dbLatest.get(m.id) ?? null,
            latestHealth: health.get(m.id) ?? null,
            activeAlerts: a?.count ?? 0,
            highestSeverity: a?.highest ?? null,
          };
        }),
      );
    }),
  );
  return router;
}
