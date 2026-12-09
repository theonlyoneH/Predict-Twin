import { useEffect, useState } from 'react';
import { api } from '../api';
import { lastStatus, onOpenChange, subscribe } from '../live';
import type { LiveReading, MachineStatus } from '../types';

const MAX_POINTS = 300;

/** Merge by timestamp, keep ascending order and only the newest `max` points. */
export function mergeByTs<T extends { ts: string }>(prev: T[], incoming: T[], max = MAX_POINTS): T[] {
  if (incoming.length === 1 && (prev.length === 0 || prev[prev.length - 1].ts < incoming[0].ts)) {
    const next = prev.length >= max ? prev.slice(prev.length - max + 1) : prev.slice();
    next.push(incoming[0]);
    return next;
  }
  const byTs = new Map(prev.map((r) => [r.ts, r]));
  for (const r of incoming) byTs.set(r.ts, r);
  return [...byTs.values()].sort((a, b) => a.ts.localeCompare(b.ts)).slice(-max);
}

/** Whether the shared WebSocket is open. */
export function useSocketOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => onOpenChange(setOpen), []);
  return open;
}

/**
 * Live readings and status for one machine: backfills the last few minutes
 * over REST on every (re)connect, then appends readings pushed over the shared socket.
 */
export function useWebSocket(machineId: number) {
  const [readings, setReadings] = useState<LiveReading[]>([]);
  const [status, setStatus] = useState<MachineStatus | null>(() => lastStatus(machineId));
  const socketOpen = useSocketOpen();

  useEffect(() => {
    setReadings([]);
    setStatus(lastStatus(machineId));
    let disposed = false;
    const unsubMsg = subscribe((msg) => {
      if (msg.machineId !== machineId) return;
      if (msg.type === 'reading') setReadings((prev) => mergeByTs(prev, [msg.data]));
      else if (msg.type === 'status') setStatus(msg.data);
    });
    const unsubOpen = onOpenChange((open) => {
      if (!open) return;
      api
        .readings(machineId, new Date(Date.now() - MAX_POINTS * 1000))
        .then((rows) => !disposed && setReadings((prev) => mergeByTs(prev, rows)))
        .catch(() => undefined);
    });
    return () => {
      disposed = true;
      unsubMsg();
      unsubOpen();
    };
  }, [machineId]);

  return { readings, status, socketOpen };
}
