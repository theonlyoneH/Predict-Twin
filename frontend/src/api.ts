import type { Alert, AlertStatus, FleetMachine, HealthBucket, HealthResult, LimitsConfig, LiveReading, TimelineEvent } from './types';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  return body as T;
}

const qs = (params: Record<string, string | number | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const api = {
  fleet: () => request<FleetMachine[]>('/fleet'),
  limits: () => request<LimitsConfig>('/config/limits'),
  readings: (machineId: number, from: Date, limit = 300, bucket?: string) =>
    request<{ readings: LiveReading[] }>(
      `/machines/${machineId}/readings${qs({ from: from.toISOString(), limit, bucket })}`,
    ).then((r) => r.readings),
  health: (machineId: number, from: Date, limit = 5000) =>
    request<{ health: HealthResult[] }>(`/machines/${machineId}/health${qs({ from: from.toISOString(), limit })}`).then(
      (r) => r.health,
    ),
  healthBuckets: (machineId: number, from: Date, bucket: string) =>
    request<{ health: HealthBucket[] }>(`/machines/${machineId}/health${qs({ from: from.toISOString(), bucket })}`).then(
      (r) => r.health,
    ),
  healthLatest: (machineId: number) => request<HealthResult>(`/machines/${machineId}/health/latest`),
  machineAlerts: (machineId: number, from: Date) =>
    request<Alert[]>(`/machines/${machineId}/alerts${qs({ from: from.toISOString() })}`),
  alerts: (statuses: AlertStatus[], machineId?: number, limit = 200, from?: Date | null) =>
    request<Alert[]>(`/alerts${qs({ status: statuses.join(','), machineId, limit, from: from?.toISOString() })}`),
  events: (machineId: number, limit = 100) => request<TimelineEvent[]>(`/machines/${machineId}/events${qs({ limit })}`),
  ack: (id: number, by = 'operator') => request<Alert>(`/alerts/${id}/ack`, { method: 'POST', body: JSON.stringify({ by }) }),
  resolve: (id: number) => request<Alert>(`/alerts/${id}/resolve`, { method: 'POST' }),
  setMode: (machineId: number, mode: string) =>
    request(`/machines/${machineId}/mode`, { method: 'POST', body: JSON.stringify({ mode }) }),
  setSpeed: (machineId: number, speedFactor: number) =>
    request(`/machines/${machineId}/speed`, { method: 'POST', body: JSON.stringify({ speedFactor }) }),
  reset: (machineId: number) => request(`/machines/${machineId}/reset`, { method: 'POST' }),
};
