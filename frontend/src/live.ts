/**
 * One WebSocket for the whole app. Hooks subscribe to messages and filter by
 * machineId themselves. Reconnects with exponential backoff (max 10 s) and
 * tells subscribers on every (re)open so they can backfill over REST.
 */
import type { MachineStatus, WsMessage } from './types';

type MessageFn = (msg: WsMessage) => void;
type OpenFn = (open: boolean) => void;

const messageSubs = new Set<MessageFn>();
const openSubs = new Set<OpenFn>();
let ws: WebSocket | null = null;
let open = false;
let retry = 0;
let timer: number | undefined;
/**
 * Newest status per machine. The backend sends every status once when the socket opens and afterwards only on a
 * change, so a page that mounts later (e.g. fleet → machine) starts from here instead of "offline".
 */
const statuses = new Map<number, MachineStatus>();

function wsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${window.location.host}/ws`;
}

function setOpen(v: boolean) {
  open = v;
  for (const fn of openSubs) fn(v);
}

function connect() {
  ws = new WebSocket(wsUrl());
  ws.onopen = () => {
    retry = 0;
    setOpen(true);
  };
  ws.onmessage = (ev) => {
    let msg: WsMessage;
    try {
      msg = JSON.parse(ev.data) as WsMessage;
    } catch {
      return;
    }
    if (msg.type === 'status') statuses.set(msg.machineId, msg.data);
    for (const fn of messageSubs) fn(msg);
  };
  ws.onclose = () => {
    ws = null;
    if (open) setOpen(false);
    const delay = Math.min(10_000, 500 * 2 ** retry++);
    timer = window.setTimeout(() => {
      timer = undefined;
      connect();
    }, delay);
  };
  ws.onerror = () => ws?.close();
}

function ensure() {
  if (!ws && timer === undefined) connect();
}

/** Last status received for a machine, or null if none yet. */
export function lastStatus(machineId: number): MachineStatus | null {
  return statuses.get(machineId) ?? null;
}

export function isOpen(): boolean {
  return open;
}

/** Subscribe to every message. Returns an unsubscribe function. */
export function subscribe(fn: MessageFn): () => void {
  messageSubs.add(fn);
  ensure();
  return () => {
    messageSubs.delete(fn);
  };
}

/** Subscribe to socket open/close. Called immediately with the current state. */
export function onOpenChange(fn: OpenFn): () => void {
  openSubs.add(fn);
  fn(open);
  ensure();
  return () => {
    openSubs.delete(fn);
  };
}

/** Skip the backoff wait and reconnect immediately. */
export function reconnectNow(): void {
  if (ws) return;
  window.clearTimeout(timer);
  timer = undefined;
  retry = 0;
  connect();
}
