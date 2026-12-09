import { UNAUTHORIZED_EVENT } from './auth';
import type { Alert, AlertStatus, BrowseNode, Connection, FleetMachine, HealthBucket, HealthHistoryPoint, HealthResult, LimitsConfig, LiveReading, MachineConfig, ManagedUser, ModelInfo, Profile, RetentionRun, StorageReport, TimelineEvent, TwinInfo, TwinPartSpec, UserRole } from './types';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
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
  /** Long-term history: one point per 10 minutes (default: the last 30 days). */
  healthHistory: (machineId: number, from?: Date) =>
    request<{ from: string; to: string; bucketS: number; count: number; history: HealthHistoryPoint[] }>(
      `/machines/${machineId}/health/history${qs({ from: from?.toISOString() })}`,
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
  knob: (machineId: number, key: string, value: unknown) =>
    request(`/machines/${machineId}/knob`, { method: 'POST', body: JSON.stringify({ key, value }) }),

  // login accounts (admin only), and the signed-in user's own password
  users: () => request<{ enabled: boolean; users: ManagedUser[] }>('/users'),
  createUser: (body: { name: string; password: string; role: UserRole }) => request<ManagedUser>('/users', { method: 'POST', body: JSON.stringify(body) }),
  updateUser: (id: number, body: { role?: UserRole; password?: string }) =>
    request<ManagedUser>(`/users/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteUser: (id: number) => request<Record<string, never>>(`/users/${id}`, { method: 'DELETE' }),
  storage: () => request<StorageReport>('/system/storage'),
  runRetention: () => request<RetentionRun>('/system/retention/run', { method: 'POST' }),
  changePassword: (current: string, password: string) =>
    request<{ ok: boolean }>('/auth/password', { method: 'POST', body: JSON.stringify({ current, password }) }),

  // configurable machines
  machines: () => request<MachineConfig[]>('/machines'),
  machineConfig: (id: number) => request<MachineConfig>(`/machines/${id}/config`),
  createMachine: (body: Record<string, unknown>) => request<MachineConfig>('/machines', { method: 'POST', body: JSON.stringify(body) }),
  updateMachine: (id: number, body: Record<string, unknown>) =>
    request<MachineConfig>(`/machines/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteMachine: (id: number) => request(`/machines/${id}`, { method: 'DELETE' }),
  model: (id: number) => request<ModelInfo>(`/machines/${id}/model`),
  train: (id: number, minutes?: number) =>
    request<{ model_version: string; report: Record<string, unknown> }>(`/machines/${id}/train`, { method: 'POST', body: JSON.stringify({ minutes }) }),
  profiles: () => request<Profile[]>('/profiles'),
  connections: () => request<Connection[]>('/connections'),
  createConnection: (body: Record<string, unknown>) => request<Connection>('/connections', { method: 'POST', body: JSON.stringify(body) }),
  updateConnection: (id: number, body: Record<string, unknown>) =>
    request<Connection>(`/connections/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteConnection: (id: number) => request(`/connections/${id}`, { method: 'DELETE' }),
  testConnection: (body: Record<string, unknown>) =>
    request<{ ok: boolean; error?: string; nodes?: BrowseNode[]; registers?: number[]; ports?: Record<string, string> }>('/connections/test', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  // generated digital twins
  twin: (id: number) => request<TwinInfo>(`/machines/${id}/twin`),
  saveTwinParts: (id: number, parts: TwinPartSpec[]) => request<TwinInfo>(`/machines/${id}/twin`, { method: 'PUT', body: JSON.stringify({ parts }) }),
  twinAuto: (id: number) => request<TwinInfo>(`/machines/${id}/twin/auto`, { method: 'POST' }),
  twinUse: (id: number, twin: 'generated' | 'builtin') => request<TwinInfo>(`/machines/${id}/twin/use`, { method: 'POST', body: JSON.stringify({ twin }) }),
  saveTwinThumbnail: (id: number, image: string) =>
    request<TwinInfo>(`/machines/${id}/twin/thumbnail`, { method: 'POST', body: JSON.stringify({ image }) }),
  deleteTwinModel: (id: number) => request<TwinInfo>(`/machines/${id}/twin/model`, { method: 'DELETE' }),
  generateTwin: (id: number, body: { prompt?: string; image?: string; generator: 'local' | 'meshy' }) =>
    request<TwinInfo>(`/machines/${id}/twin/generate`, { method: 'POST', body: JSON.stringify(body) }),
  uploadTwinModel: async (id: number, file: File) => {
    const res = await fetch(`/api/machines/${id}/twin/model?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    if (!res.ok) throw new Error(body.error ?? `${res.status} ${res.statusText}`);
    return body as TwinInfo;
  },
  browse: (connectionId: number, nodeId?: string) => request<BrowseNode[]>(`/connections/${connectionId}/browse${qs({ nodeId })}`),
};
