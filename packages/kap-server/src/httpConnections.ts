import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';

export interface HttpConnections {
  closeWhenIdle(): void;
}

export function trackHttpConnections(server: Server): HttpConnections {
  const pendingResponses = new Map<Socket, Set<ServerResponse>>();
  let closing = false;

  server.on('connection', (socket: Socket) => {
    pendingResponses.set(socket, new Set());
    socket.once('close', () => pendingResponses.delete(socket));
  });
  server.on('upgrade', (request: IncomingMessage) => {
    pendingResponses.delete(request.socket);
  });
  server.on('request', (request: IncomingMessage, response: ServerResponse) => {
    const socket = request.socket;
    const pending = pendingResponses.get(socket);
    if (pending === undefined) return;
    pending.add(response);
    response.once('close', () => {
      pending.delete(response);
      if (closing && pending.size === 0) socket.destroySoon();
    });
  });

  return {
    closeWhenIdle: () => {
      closing = true;
      for (const [socket, pending] of pendingResponses) {
        if (pending.size === 0) socket.destroySoon();
      }
    },
  };
}
