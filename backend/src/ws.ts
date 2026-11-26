import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { OpcStatus, WsMessage } from './types';

/** WebSocket endpoint at /ws that broadcasts every merged reading and status change. */
export function createWsHub(server: Server, getStatus: () => OpcStatus) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  const alive = new WeakMap<WebSocket, boolean>();

  wss.on('connection', (socket) => {
    alive.set(socket, true);
    socket.on('pong', () => alive.set(socket, true));
    socket.send(JSON.stringify({ type: 'status', data: getStatus() } satisfies WsMessage));
  });

  // Drop dead clients so broadcast doesn't pile up on half-open sockets.
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (!alive.get(socket)) {
        socket.terminate();
        continue;
      }
      alive.set(socket, false);
      socket.ping();
    }
  }, 30_000);
  wss.on('close', () => clearInterval(heartbeat));

  return {
    broadcast(msg: WsMessage): void {
      const payload = JSON.stringify(msg);
      for (const socket of wss.clients) {
        if (socket.readyState === WebSocket.OPEN) socket.send(payload);
      }
    },
    clientCount: () => wss.clients.size,
    close: () => new Promise<void>((resolve) => wss.close(() => resolve())),
  };
}
