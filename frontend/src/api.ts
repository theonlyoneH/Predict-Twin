import type { LiveReading } from './types';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
  return body as T;
}

export const api = {
  readings: (machineId: number, from: Date, limit = 300) =>
    request<{ readings: LiveReading[] }>(
      `/machines/${machineId}/readings?from=${encodeURIComponent(from.toISOString())}&limit=${limit}`,
    ).then((r) => r.readings),
  setMode: (machineId: number, mode: string) =>
    request(`/machines/${machineId}/mode`, { method: 'POST', body: JSON.stringify({ mode }) }),
  setSpeed: (machineId: number, speedFactor: number) =>
    request(`/machines/${machineId}/speed`, { method: 'POST', body: JSON.stringify({ speedFactor }) }),
  reset: (machineId: number) => request(`/machines/${machineId}/reset`, { method: 'POST' }),
};
