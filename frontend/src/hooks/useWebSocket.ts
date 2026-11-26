import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { LiveReading, OpcStatus, WsMessage } from '../types';

const MAX_POINTS = 300;

function wsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${window.location.host}/ws`;
}

/** Merge by timestamp, keep ascending order and only the newest MAX_POINTS. */
function merge(prev: LiveReading[], incoming: LiveReading[]): LiveReading[] {
  const byTs = new Map(prev.map((r) => [r.ts, r]));
  for (const r of incoming) byTs.set(r.ts, r);
  return [...byTs.values()].sort((a, b) => a.ts.localeCompare(b.ts)).slice(-MAX_POINTS);
}

/**
 * Live readings for one machine: backfills the last few minutes over REST,
 * then appends every reading pushed over the WebSocket. Reconnects with backoff.
 */
export function useWebSocket(machineId: number) {
  const [readings, setReadings] = useState<LiveReading[]>([]);
  const [status, setStatus] = useState<OpcStatus | null>(null);
  const [socketOpen, setSocketOpen] = useState(false);
  const retry = useRef(0);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let timer: number | undefined;
    let disposed = false;

    const connect = () => {
      ws = new WebSocket(wsUrl());
      ws.onopen = () => {
        retry.current = 0;
        setSocketOpen(true);
        // Fill the gap since we were last connected (or the initial window).
        api
          .readings(machineId, new Date(Date.now() - MAX_POINTS * 1000))
          .then((rows) => !disposed && setReadings((prev) => merge(prev, rows)))
          .catch(() => undefined);
      };
      ws.onmessage = (ev) => {
        const msg = JSON.parse(ev.data) as WsMessage;
        if (msg.type === 'reading' && msg.data.machineId === machineId) {
          setReadings((prev) => merge(prev, [msg.data]));
        } else if (msg.type === 'status') {
          setStatus(msg.data);
        }
      };
      ws.onclose = () => {
        setSocketOpen(false);
        if (disposed) return;
        const delay = Math.min(10_000, 500 * 2 ** retry.current++);
        timer = window.setTimeout(connect, delay);
      };
      ws.onerror = () => ws?.close();
    };

    connect();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      ws?.close();
    };
  }, [machineId]);

  return { readings, status, socketOpen };
}
