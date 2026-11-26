import { Router } from 'express';
import { Machine } from '../models';
import { latestReadings } from '../readings';
import type { FleetManager } from '../devices/manager';
import type { AlertSeverity, HealthResult, LiveReading } from '../types';
import { wrap } from './util';

export interface FleetProviders {
  /** Latest health row per machine (null until the scorer has produced one). */
  latestHealth: (machineIds: number[]) => Promise<Map<number, HealthResult>>;
  /** Open (active + acknowledged) alerts per machine. */
  alertSummary: (machineIds: number[]) => Promise<Map<number, { count: number; highest: AlertSeverity | null }>>;
}

export function fleetRouter(fleet: FleetManager, providers: FleetProviders, liveLatest: Map<number, LiveReading>): Router {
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
            profile: st?.profile ?? null,
            simulated: st?.simulated ?? false,
            connectionKind: st?.connectionKind ?? null,
            modelStatus: st?.modelStatus ?? 'unknown',
            sensors: fleet.getMachine(m.id)?.sensors.map((s) => ({ key: s.key, label: s.label, unit: s.unit, digits: s.digits, kind: s.kind })) ?? [],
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
