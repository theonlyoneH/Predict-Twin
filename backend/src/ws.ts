import type { IncomingMessage, Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { WsMessage } from './types';

/**
 * WebSocket endpoint at /ws. Broadcasts every message to every client; each
 * message carries machineId so clients filter for the machine(s) they show.
 */
export function createWsHub(server: Server, allow: (req: IncomingMessage) => boolean, onConnect: () => WsMessage[]) {
  // verifyClient rejects the upgrade with 401 when the request carries no valid session
  const wss = new WebSocketServer({ server, path: '/ws', verifyClient: ({ req }: { req: IncomingMessage }) => allow(req) });
  const alive = new WeakMap<WebSocket, boolean>();

  wss.on('connection', (socket) => {
    alive.set(socket, true);
    socket.on('pong', () => alive.set(socket, true));
    for (const msg of onConnect()) socket.send(JSON.stringify(msg));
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

export type WsHub = ReturnType<typeof createWsHub>;
