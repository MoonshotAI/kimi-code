import { describe, expect, it } from 'bun:test';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { IpcChannel } from '../src/transports/ipc/channel.js';
import type { IpcFrame } from '../src/transports/ipc/codec.js';

/**
 * Windows cannot listen on a Unix-socket path (Node throws EACCES), but named
 * pipes are the same string-addressed `node:net` transport, so the channel is
 * exercised through `\\.\pipe\...` there and through a socket file elsewhere.
 */
function endpoint(name: string): string {
  const unique = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\klient-${name}-${unique}`
    : join(tmpdir(), `klient-${name}-${unique}.sock`);
}

interface Peer {
  readonly path: string;
  readonly frames: IpcFrame[];
  /** Frames the peer pushed towards the client. */
  send(frame: IpcFrame): void;
  close(): Promise<void>;
}

async function startPeer(name: string): Promise<Peer> {
  const path = endpoint(name);
  const frames: IpcFrame[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {
      /* the channel destroys the socket on purpose in some cases */
    });
    let buffered = '';
    socket.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('utf8');
      for (;;) {
        const newline = buffered.indexOf('\n');
        if (newline === -1) break;
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        if (line.trim().length === 0) continue;
        frames.push(JSON.parse(line) as IpcFrame);
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => {
      resolve();
    });
  });
  return {
    path,
    frames,
    send: (frame) => {
      for (const socket of sockets) socket.write(`${JSON.stringify(frame)}\n`);
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => {
          resolve();
        });
      }),
  };
}

function streamEntries(channel: IpcChannel): number {
  return (channel as unknown as { streams: Map<string, unknown> }).streams.size;
}

type StreamIterator = AsyncIterator<unknown> & {
  return(): Promise<IteratorResult<unknown>>;
};

function openStream(channel: IpcChannel): StreamIterator {
  return channel.stream({}, 'svc', 'method', [])[Symbol.asyncIterator]() as StreamIterator;
}

async function settle(ms = 250): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe('ipc channel stream lifecycle', () => {
  it('never starts a host stream when return() lands before the handshake completes', async () => {
    const peer = await startPeer('cancel-before-ready');
    const channel = new IpcChannel({ socketPath: peer.path });

    try {
      const iterator = openStream(channel);
      // `next()` queues the handshake continuation; `return()` runs before the
      // socket's `connect` event, so the continuation must not start anything.
      const pending = iterator.next();
      const returned = await iterator.return();
      expect(returned).toEqual({ done: true, value: undefined });
      await pending;

      await settle();

      expect(peer.frames.filter((frame) => frame.type === 'stream')).toEqual([]);
      expect(streamEntries(channel)).toBe(0);

      // A terminal frame that arrives anyway must not resurrect an entry.
      peer.send({ type: 'stream_end', id: 'i1_1' });
      await settle(50);
      expect(streamEntries(channel)).toBe(0);
    } finally {
      await channel.close();
      await peer.close();
    }
  });

  it('releases the stream entry when a terminal frame arrives after return()', async () => {
    const peer = await startPeer('cancel-after-ready');
    const channel = new IpcChannel({ socketPath: peer.path });

    try {
      const iterator = openStream(channel);
      const pending = iterator.next();
      await settle();
      expect(peer.frames.some((frame) => frame.type === 'stream')).toBe(true);
      expect(streamEntries(channel)).toBe(1);

      await iterator.return();
      expect(streamEntries(channel)).toBe(0);
      await settle(100);
      expect(peer.frames.some((frame) => frame.type === 'stream_cancel')).toBe(true);

      // The host may already have had frames in flight; they must be dropped
      // and must not leave an entry behind.
      const streamId = peer.frames.find((frame) => frame.type === 'stream')?.id ?? '';
      peer.send({ type: 'stream_data', id: streamId, data: { late: true } });
      peer.send({ type: 'stream_end', id: streamId });
      await settle(50);
      expect(streamEntries(channel)).toBe(0);
      await pending;
    } finally {
      await channel.close();
      await peer.close();
    }
  });

  it('cancels the host stream when the caller deadline expires', async () => {
    const peer = await startPeer('deadline-cancel');
    const channel = new IpcChannel({ socketPath: peer.path });

    try {
      const iterator = channel.stream({}, 'svc', 'method', [], {
        timeoutMs: 500,
      })[Symbol.asyncIterator]() as StreamIterator;
      // Attach the rejection handler before awaiting anything: the deadline
      // rejects while `settle()` below is still pending.
      const outcome = iterator.next().then(
        () => undefined,
        (error: unknown) => error,
      );
      // The deadline is well past `settle()`, so the `stream` frame must
      // already be on the wire when it is asserted — a loaded runner cannot
      // turn this into a confusing failure.
      await settle();
      expect(peer.frames.some((frame) => frame.type === 'stream')).toBe(true);

      // The deadline must reject the pending `next()` …
      const error = await outcome;
      expect(String(error)).toMatch(/stream timed out after 500ms/);
      expect(streamEntries(channel)).toBe(0);

      // … and must tell the host to stop, or the engine-side stream keeps
      // running into a socket nobody reads.
      await settle(100);
      expect(peer.frames.some((frame) => frame.type === 'stream_cancel')).toBe(true);
    } finally {
      await channel.close();
      await peer.close();
    }
  });
});
