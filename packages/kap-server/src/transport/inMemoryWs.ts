import { EventEmitter } from 'node:events';
import type { IncomingMessage } from 'node:http';

import type { WebSocket, WebSocketServer } from 'ws';

import { WS_PATH as WS_PATH_V1 } from './ws/v1/registerWsV1';

export interface InMemoryKapClientSocket {
  send(frame: unknown): void;
  onMessage(listener: (frame: unknown) => void): () => void;
  onClose(listener: (code: number, reason: string) => void): () => void;
  close(code?: number, reason?: string): void;
}

class InMemoryServerWebSocket extends EventEmitter {
  readonly OPEN = 1;
  readonly CLOSED = 3;
  readyState = 1;
  readonly bufferedAmount = 0;

  constructor(
    private readonly onServerSend: (data: string) => void,
    private readonly onServerClose: (code: number, reason: string) => void,
  ) {
    super();
  }

  send(data: string): void {
    if (this.readyState !== this.OPEN) return;
    this.onServerSend(data);
  }

  ping(): void {
    if (this.readyState !== this.OPEN) return;
    this.emit('pong');
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState !== this.OPEN) return;
    this.readyState = this.CLOSED;
    this.onServerClose(code, reason);
    this.emit('close', code, Buffer.from(reason, 'utf8'));
  }

  deliverClientMessage(data: string): void {
    if (this.readyState !== this.OPEN) return;
    this.emit('message', Buffer.from(data, 'utf8'));
  }

  deliverClientClose(code = 1000, reason = ''): void {
    if (this.readyState !== this.OPEN) return;
    this.readyState = this.CLOSED;
    this.emit('close', code, Buffer.from(reason, 'utf8'));
  }
}

export function connectInMemoryWs(wssV1: WebSocketServer): InMemoryKapClientSocket {
  const messageListeners = new Set<(frame: unknown) => void>();
  const closeListeners = new Set<(code: number, reason: string) => void>();
  let closed = false;

  const notifyClose = (code: number, reason: string): void => {
    if (closed) return;
    closed = true;
    for (const listener of Array.from(closeListeners)) {
      try {
        listener(code, reason);
      } catch {}
    }
    messageListeners.clear();
    closeListeners.clear();
  };

  const serverSocket = new InMemoryServerWebSocket(
    (raw) => {
      let frame: unknown;
      try {
        frame = JSON.parse(raw);
      } catch {
        return;
      }
      if (
        typeof frame === 'object' &&
        frame !== null &&
        'type' in frame &&
        (frame as { type: unknown }).type === 'ping'
      ) {
        queueMicrotask(() => {
          serverSocket.deliverClientMessage(JSON.stringify({ type: 'pong' }));
        });
        return;
      }
      queueMicrotask(() => {
        if (closed) return;
        for (const listener of Array.from(messageListeners)) {
          try {
            listener(frame);
          } catch {}
        }
      });
    },
    (code, reason) => {
      queueMicrotask(() => notifyClose(code, reason));
    },
  );

  const fakeReq = {
    url: WS_PATH_V1,
    headers: { 'user-agent': 'kimi-cli-in-memory' },
    socket: { remoteAddress: 'in-memory' },
  } as unknown as IncomingMessage;

  wssV1.emit('connection', serverSocket as unknown as WebSocket, fakeReq);

  return {
    send(frame: unknown): void {
      if (closed) return;
      const serialized = JSON.stringify(frame);
      queueMicrotask(() => {
        serverSocket.deliverClientMessage(serialized);
      });
    },
    onMessage(listener: (frame: unknown) => void): () => void {
      messageListeners.add(listener);
      return () => {
        messageListeners.delete(listener);
      };
    },
    onClose(listener: (code: number, reason: string) => void): () => void {
      closeListeners.add(listener);
      return () => {
        closeListeners.delete(listener);
      };
    },
    close(code = 1000, reason = ''): void {
      if (closed) return;
      notifyClose(code, reason);
      serverSocket.deliverClientClose(code, reason);
    },
  };
}
