import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import { onOpenChange, subscribe } from '../live';
import { healthBand } from '../types';
import type { Alert, AlertStatus, Connection, FleetMachine, HealthHistoryPoint, HealthResult, LimitsConfig, MachineConfig, ModelInfo, Profile, TimelineEvent } from '../types';
import { mergeByTs } from './useWebSocket';

// ---- limits (one fetch per page load) ---------------------------------------------

let limitsPromise: Promise<LimitsConfig> | null = null;

export function useLimits(): LimitsConfig | null {
  const [limits, setLimits] = useState<LimitsConfig | null>(null);
  useEffect(() => {
    limitsPromise ??= api.limits().catch((e) => {
      limitsPromise = null;
      throw e;
    });
    let alive = true;
    limitsPromise.then((l) => alive && setLimits(l)).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return limits;
}

// ---- fleet -------------------------------------------------------------------------

export interface SparkPoint {
  ts: string;
  health: number | null;
}

const SPARK_WINDOW_MS = 10 * 60 * 1000;

/** /api/fleet plus live updates; each machine also gets a 10-minute health sparkline. */
function useFleetSource() {
  const [machines, setMachines] = useState<FleetMachine[] | null>(null);
  const [sparks, setSparks] = useState<Record<number, SparkPoint[]>>({});
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const m = await api.fleet();
      setMachines(m);
      setError(null);
      const from = new Date(Date.now() - SPARK_WINDOW_MS);
      const series = await Promise.all(
        m.map((x) => api.healthBuckets(x.id, from, '10s').catch(() => [])),
      );
      setSparks(Object.fromEntries(m.map((x, i) => [x.id, series[i].map((b) => ({ ts: b.ts, health: b.healthPct }))])));
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    const unsubOpen = onOpenChange((open) => open && void load());
    // Counts and availability are cheap to refresh; live values come over the socket.
    const t = window.setInterval(() => {
      api.fleet().then(setMachines).catch(() => undefined);
    }, 15_000);
    const unsub = subscribe((msg) => {
      if (msg.type === 'health') {
        const { type: _t, ...h } = msg;
        setMachines((prev) => prev?.map((m) => (m.id === msg.machineId ? { ...m, latestHealth: h as HealthResult } : m)) ?? prev);
        setSparks((prev) => {
          const cut = new Date(Date.now() - SPARK_WINDOW_MS).toISOString();
          const pts = [...(prev[msg.machineId] ?? []).filter((p) => p.ts >= cut), { ts: msg.ts, health: msg.healthPct }];
          return { ...prev, [msg.machineId]: pts };
        });
      } else if (msg.type === 'reading') {
        setMachines((prev) => prev?.map((m) => (m.id === msg.machineId ? { ...m, latestReading: msg.data } : m)) ?? prev);
      } else if (msg.type === 'status') {
        setMachines(
          (prev) =>
            prev?.map((m) =>
              m.id === msg.machineId
                ? { ...m, mode: msg.data.mode, speedFactor: msg.data.speedFactor, wear: msg.data.wear, available: msg.data.available && msg.data.connected }
                : m,
            ) ?? prev,
        );
      } else if (msg.type === 'alert') {
        api.fleet().then(setMachines).catch(() => undefined);
      }
    });
    return () => {
      unsubOpen();
      unsub();
      window.clearInterval(t);
    };
  }, [load]);

  return { machines, sparks, error, reload: load };
}

type FleetState = ReturnType<typeof useFleetSource>;
const FleetCtx = createContext<FleetState | null>(null);

/** What the shell and page headers show of a machine. Changes far less often than its readings. */
function summaryKey(machines: FleetMachine[] | null): string {
  if (!machines) return '';
  return JSON.stringify(
    machines.map((m) => {
      const h = m.latestHealth?.healthPct;
      return [m.id, m.name, m.location, m.profile, m.available, m.mode, m.modelStatus, m.activeAlerts, m.highestSeverity, h == null ? null : Math.round(h), healthBand(h)];
    }),
  );
}
const FleetSummaryCtx = createContext<FleetMachine[] | null>(null);

/** One fleet subscription for the whole app (sidebar, machine switcher, fleet page). */
export function FleetProvider({ children }: { children: ReactNode }) {
  const fleet = useFleetSource();
  const key = summaryKey(fleet.machines);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const summary = useMemo(() => fleet.machines, [key]);
  return createElement(FleetCtx.Provider, { value: fleet }, createElement(FleetSummaryCtx.Provider, { value: summary }, children));
}

/**
 * The fleet for names and states only: updates when a name, state, rounded health or alert count changes, not on every
 * reading. `latestReading` and the unrounded scores in it can be old; use useFleet() for those.
 */
export function useFleetSummary(): FleetMachine[] | null {
  return useContext(FleetSummaryCtx);
}

export function useFleet(): FleetState {
  const v = useContext(FleetCtx);
  if (!v) throw new Error('useFleet needs <FleetProvider>');
  return v;
}

/** Machine id -> name, from the shared fleet. */
export function useMachineNames(): Record<number, string> {
  const machines = useFleetSummary();
  return useMemo(() => Object.fromEntries((machines ?? []).map((m) => [m.id, m.name])), [machines]);
}

/** Machine timeline (alerts, resets, mode changes), refreshed on related live events. */
export function useEvents(machineId: number, limit = 100) {
  const [events, setEvents] = useState<TimelineEvent[] | null>(null);
  useEffect(() => {
    let alive = true;
    let t: number | undefined;
    const load = () =>
      api
        .events(machineId, limit)
        .then((e) => alive && setEvents(e))
        .catch(() => undefined);
    load();
    const unsub = subscribe((msg) => {
      if ((msg.type === 'alert' || msg.type === 'status') && msg.machineId === machineId) {
        window.clearTimeout(t);
        t = window.setTimeout(load, 600); // writes land asynchronously; debounce bursts
      }
    });
    return () => {
      alive = false;
      window.clearTimeout(t);
      unsub();
    };
  }, [machineId, limit]);
  return events;
}

// ---- machine health ------------------------------------------------------------------

export type Range = 'live' | '30m' | '6h' | '24h';
export const RANGES: Record<Range, { label: string; ms: number; bucket?: string }> = {
  live: { label: 'Live (5 min)', ms: 5 * 60 * 1000 },
  '30m': { label: '30 min', ms: 30 * 60 * 1000, bucket: '5s' },
  '6h': { label: '6 h', ms: 6 * 3600 * 1000, bucket: '1m' },
  '24h': { label: '24 h', ms: 24 * 3600 * 1000, bucket: '5m' },
};

export interface HealthPoint {
  ts: string;
  health: number | null;
  risk: number | null;
}

/**
 * Health series for one machine and range, plus the newest full result (KPIs,
 * digital twin). Live range: raw 1 Hz rows, topped up after every WS health message.
 * Longer ranges: server-side buckets, refreshed every 15 s.
 */
export function useMachineHealth(machineId: number, range: Range) {
  const [points, setPoints] = useState<HealthPoint[]>([]);
  const [latest, setLatest] = useState<HealthResult | null>(null);
  const lastTs = useRef<string | null>(null);

  useEffect(() => {
    setLatest(null);
    api
      .healthLatest(machineId)
      .then((h) => setLatest((cur) => cur ?? h))
      .catch(() => undefined);
  }, [machineId]);

  useEffect(() => {
    let alive = true;
    const r = RANGES[range];
    setPoints([]);
    lastTs.current = null;
    const toPoint = (h: { ts: string; healthPct: number | null; failureRisk: number | null }): HealthPoint => ({
      ts: h.ts,
      health: h.healthPct,
      risk: h.failureRisk,
    });

    const loadRaw = async (from: Date) => {
      const rows = await api.health(machineId, from);
      if (!alive || !rows.length) return;
      lastTs.current = rows[rows.length - 1].ts;
      setPoints((prev) => mergeByTs(prev, rows.map(toPoint), r.ms / 1000 + 60).filter((p) => p.ts >= new Date(Date.now() - r.ms).toISOString()));
    };
    const loadBuckets = async () => {
      const rows = await api.healthBuckets(machineId, new Date(Date.now() - r.ms), r.bucket!);
      if (alive) setPoints(rows.map(toPoint));
    };

    const initial = () => (r.bucket ? loadBuckets() : loadRaw(new Date(Date.now() - r.ms))).catch(() => undefined);
    const unsubOpen = onOpenChange((open) => open && void initial());
    const unsub = subscribe((msg) => {
      if (msg.type === 'health' && msg.machineId === machineId) {
        const { type: _t, ...h } = msg;
        setLatest(h as HealthResult);
        if (!r.bucket) {
          // The socket carries only the newest row of each scoring pass; fetch the rest.
          const from = lastTs.current ? new Date(Date.parse(lastTs.current) + 1) : new Date(Date.now() - r.ms);
          void loadRaw(from).catch(() => undefined);
        }
      } else if (msg.type === 'alert' && msg.machineId === machineId && msg.event === 'resolved' && msg.alert.resolvedReason === 'reset') {
        setLatest(null);
      }
    });
    const t = r.bucket ? window.setInterval(() => void loadBuckets().catch(() => undefined), 15_000) : undefined;
    return () => {
      alive = false;
      unsubOpen();
      unsub();
      if (t) window.clearInterval(t);
    };
  }, [machineId, range]);

  return { points, latest };
}

/** How often the long-term history gets a new point (the backend stores one per 10 minutes). */
export const HISTORY_BUCKET_MS = 10 * 60 * 1000;

/**
 * Long-term health history of one machine: the last 30 days, one point per 10 minutes, reloaded every 10 minutes.
 * `error` is set when the backend has no history (e.g. an older backend without the endpoint).
 */
export function useHealthHistory(machineId: number) {
  const [points, setPoints] = useState<HealthHistoryPoint[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setPoints(null);
    setError(null);
    const load = () =>
      api
        .healthHistory(machineId)
        .then((r) => {
          if (!alive) return;
          setPoints(r.history);
          setError(null);
        })
        .catch((e: Error) => alive && setError(e.message));
    load();
    const t = window.setInterval(load, HISTORY_BUCKET_MS);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [machineId]);
  return { points, error };
}

/** Days covered by the history, from the first bucket to the end of the last one (0 when empty). */
export function historySpanDays(points: HealthHistoryPoint[] | null | undefined): number {
  if (!points?.length) return 0;
  const first = Date.parse(points[0].ts);
  const last = Date.parse(points[points.length - 1].ts) + HISTORY_BUCKET_MS;
  return (last - first) / 86_400_000;
}

// ---- alerts ------------------------------------------------------------------------------

const OPEN: AlertStatus[] = ['active', 'acknowledged'];

/** Alerts filtered by status/machine, kept current from WS alert events. */
export function useAlerts(statuses: AlertStatus[] = OPEN, machineId?: number, limit = 200, sinceMs?: number) {
  const [alerts, setAlerts] = useState<Alert[] | null>(null);
  const key = statuses.join(',');

  const reload = useCallback(() => {
    api
      .alerts(key.split(',') as AlertStatus[], machineId, limit, sinceMs ? new Date(Date.now() - sinceMs) : null)
      .then(setAlerts)
      .catch(() => undefined);
  }, [key, machineId, limit, sinceMs]);

  useEffect(() => {
    const unsubOpen = onOpenChange((open) => open && reload());
    const unsub = subscribe((msg) => {
      if (msg.type !== 'alert' || (machineId && msg.machineId !== machineId)) return;
      const a = msg.alert;
      const wanted = key.split(',').includes(a.status);
      setAlerts((prev) => {
        if (!prev) return prev;
        const rest = prev.filter((x) => x.id !== a.id);
        return wanted ? [a, ...rest].sort((x, y) => y.raisedAt.localeCompare(x.raisedAt)) : rest;
      });
    });
    return () => {
      unsubOpen();
      unsub();
    };
  }, [key, machineId, reload]);

  return { alerts, reload };
}

/** Alerts overlapping a time range, for chart markers. */
export function useMachineAlerts(machineId: number, fromMs: number) {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .machineAlerts(machineId, new Date(Date.now() - fromMs))
        .then((a) => alive && setAlerts(a))
        .catch(() => undefined);
    load();
    const unsub = subscribe((msg) => {
      if (msg.type === 'alert' && msg.machineId === machineId) void load();
    });
    return () => {
      alive = false;
      unsub();
    };
  }, [machineId, fromMs]);
  return alerts;
}

// ---- configurable machines ------------------------------------------------------------------

/** A machine's configuration (sensors, connection, profile). Reloads when its status changes. */
export function useMachineConfig(machineId: number) {
  const [config, setConfig] = useState<MachineConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    api
      .machineConfig(machineId)
      .then((c) => {
        setConfig(c);
        setError(null);
      })
      .catch((e: Error) => setError(e.message));
  }, [machineId]);
  useEffect(() => {
    setConfig(null);
    reload();
  }, [reload]);
  return { config, error, reload };
}

export function useProfiles() {
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  useEffect(() => {
    api.profiles().then(setProfiles).catch(() => setProfiles([]));
  }, []);
  return profiles;
}

export function useConnections() {
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const reload = useCallback(() => {
    api.connections().then(setConnections).catch(() => setConnections([]));
  }, []);
  useEffect(reload, [reload]);
  return { connections, reload };
}

/** Model / learning status of a machine; polls every 10 s while it is still learning. */
export function useModelInfo(machineId: number) {
  const [info, setInfo] = useState<ModelInfo | null>(null);
  const reload = useCallback(() => {
    api.model(machineId).then(setInfo).catch(() => undefined);
  }, [machineId]);
  useEffect(() => {
    reload();
    const t = window.setInterval(reload, 10_000);
    return () => window.clearInterval(t);
  }, [reload]);
  return { info, reload };
}
