import { act, renderHook } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { MachineStatus } from './types';

/** Fake browser WebSocket: the test drives open / message by hand. */
class FakeSocket {
  static last: FakeSocket | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.last = this;
  }
  close() {}
}

const status = (machineId: number): MachineStatus =>
  ({ machineId, name: 'M1', connected: true, available: true, mode: 'normal' }) as unknown as MachineStatus;

describe('live status cache', () => {
  beforeAll(() => {
    vi.stubGlobal('WebSocket', FakeSocket);
    // the readings backfill on open
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })));
  });
  afterAll(() => vi.unstubAllGlobals());

  it('a machine page that mounts after the snapshot still gets the machine status', async () => {
    // Regression (R3 browser click-through): the backend sends every status once when the socket opens, then only on
    // change. Opening a machine from the fleet page mounted the hook after that and showed "OPC UA offline".
    const live = await import('./live');
    const { useWebSocket } = await import('./hooks/useWebSocket');
    const unsub = live.subscribe(() => undefined); // e.g. the fleet page opens the socket
    act(() => {
      FakeSocket.last!.onopen!();
      FakeSocket.last!.onmessage!({ data: JSON.stringify({ type: 'status', machineId: 1, data: status(1) }) });
    });
    expect(live.lastStatus(1)?.connected).toBe(true);
    expect(live.lastStatus(2)).toBeNull();

    const { result } = renderHook(() => useWebSocket(1));
    expect(result.current.status?.name).toBe('M1');
    expect(result.current.status?.available).toBe(true);
    unsub();
  });
});
