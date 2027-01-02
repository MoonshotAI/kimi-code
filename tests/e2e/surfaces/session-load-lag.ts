import type { BrowserContext } from '@playwright/test';

const SUBSCRIBE_FRAME = '"type":"subscribe"';

interface SocketLag {
  readonly subscribeLagMs: number | undefined;
  readonly serverMessageGapMs: number | undefined;
  readonly serverMessagesCanBeHeld: boolean | undefined;
}

export interface ServerMessageGate {
  hold(): void;
  release(): void;
}

export function slowDownSocket(
  context: BrowserContext,
  { subscribeLagMs, serverMessageGapMs, serverMessagesCanBeHeld }: SocketLag,
): ServerMessageGate | undefined {
  if (
    subscribeLagMs === undefined &&
    serverMessageGapMs === undefined &&
    serverMessagesCanBeHeld !== true
  )
    return undefined;
  const flushers = new Set<() => void>();
  let held = false;
  void context.routeWebSocket(/\/ws$/, (socket) => {
    const server = socket.connectToServer();
    let free = 0;
    const due: (string | Buffer)[] = [];
    flushers.add(() => {
      for (const message of due.splice(0)) socket.send(message);
    });
    socket.onMessage((message) => {
      const text = typeof message === 'string' ? message : Buffer.from(message).toString('utf8');
      if (subscribeLagMs === undefined || !text.includes(SUBSCRIBE_FRAME)) {
        server.send(message);
        return;
      }
      setTimeout(() => server.send(message), subscribeLagMs);
    });
    server.onMessage((message) => {
      free = Math.max(free + (serverMessageGapMs ?? 0), performance.now());
      setTimeout(() => {
        due.push(message);
        if (!held) for (const ready of due.splice(0)) socket.send(ready);
      }, free - performance.now());
    });
  });
  if (serverMessagesCanBeHeld !== true) return undefined;
  return {
    hold: () => {
      held = true;
    },
    release: () => {
      held = false;
      for (const flush of flushers) flush();
    },
  };
}
