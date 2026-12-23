import type { BrowserContext } from '@playwright/test';

const SUBSCRIBE_FRAME = '"type":"subscribe"';

interface SocketLag {
  readonly subscribeLagMs: number | undefined;
  readonly serverMessageGapMs: number | undefined;
}

export function slowDownSocket(context: BrowserContext, { subscribeLagMs, serverMessageGapMs }: SocketLag): void {
  if (subscribeLagMs === undefined && serverMessageGapMs === undefined) return;
  void context.routeWebSocket(/\/ws$/, (socket) => {
    const server = socket.connectToServer();
    let free = 0;
    socket.onMessage((message) => {
      const text = typeof message === 'string' ? message : Buffer.from(message).toString('utf8');
      if (subscribeLagMs === undefined || !text.includes(SUBSCRIBE_FRAME)) {
        server.send(message);
        return;
      }
      setTimeout(() => server.send(message), subscribeLagMs);
    });
    server.onMessage((message) => {
      if (serverMessageGapMs === undefined) {
        socket.send(message);
        return;
      }
      const now = performance.now();
      free = Math.max(free + serverMessageGapMs, now);
      setTimeout(() => socket.send(message), free - now);
    });
  });
}
