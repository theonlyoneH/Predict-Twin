import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { UNAUTHORIZED_EVENT } from './auth';
import { mockFetch, reply } from './test/fetchMock';

describe('api', () => {
  const onUnauthorized = vi.fn();
  window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  afterEach(() => onUnauthorized.mockReset());

  it('sends JSON and returns the parsed body', async () => {
    const { calls } = mockFetch({ 'POST /api/alerts/3/ack': { id: 3, status: 'acknowledged' } });
    await expect(api.ack(3)).resolves.toEqual({ id: 3, status: 'acknowledged' });
    expect(calls[0].body).toEqual({ by: 'operator' });
  });

  it('builds the query string and skips empty values', async () => {
    const { calls } = mockFetch({ 'GET /api/alerts': [] });
    await api.alerts(['active', 'acknowledged'], undefined, 50, null);
    expect(calls[0].url).toBe('/api/alerts?status=active%2Cacknowledged&limit=50');
  });

  it('throws the server error text', async () => {
    mockFetch({ 'DELETE /api/machines/2': reply(409, { error: 'machine has open alerts' }) });
    await expect(api.deleteMachine(2)).rejects.toThrow('machine has open alerts');
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('asks for a new login on 401', async () => {
    mockFetch({ 'GET /api/fleet': reply(401, { error: 'login required' }) });
    await expect(api.fleet()).rejects.toThrow('login required');
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('asks for a new login on 401 during a model upload too', async () => {
    const { calls } = mockFetch({ 'POST /api/machines/4/twin/model': reply(401, { error: 'login required' }) });
    const file = new File([new Uint8Array([1, 2, 3])], 'pump v2.glb');
    await expect(api.uploadTwinModel(4, file)).rejects.toThrow('login required');
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(calls[0].url).toBe('/api/machines/4/twin/model?name=pump%20v2.glb');
  });
});
