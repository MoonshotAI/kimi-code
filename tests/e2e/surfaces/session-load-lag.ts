import type { BrowserContext } from '@playwright/test';

const SUBSCRIBE_FRAME = '"type":"subscribe"';

export function holdSessionSubscribe(context: BrowserContext, lagMs: number | undefined): void {
  if (lagMs === undefined) return;
  void context.routeWebSocket(/\/ws$/, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const text = typeof message === 'string' ? message : Buffer.from(message).toString('utf8');
      if (!text.includes(SUBSCRIBE_FRAME)) {
        server.send(message);
        return;
      }
      setTimeout(() => server.send(message), lagMs);
    });
    server.onMessage((message) => socket.send(message));
  });
}
