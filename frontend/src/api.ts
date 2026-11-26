import type { FleetMachine, LiveReading } from './types';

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
  readings: (machineId: number, from: Date, limit = 300, bucket?: string) =>
    request<{ readings: LiveReading[] }>(
      `/machines/${machineId}/readings${qs({ from: from.toISOString(), limit, bucket })}`,
    ).then((r) => r.readings),
  setMode: (machineId: number, mode: string) =>
    request(`/machines/${machineId}/mode`, { method: 'POST', body: JSON.stringify({ mode }) }),
  setSpeed: (machineId: number, speedFactor: number) =>
    request(`/machines/${machineId}/speed`, { method: 'POST', body: JSON.stringify({ speedFactor }) }),
  reset: (machineId: number) => request(`/machines/${machineId}/reset`, { method: 'POST' }),
};

export { qs, request };
