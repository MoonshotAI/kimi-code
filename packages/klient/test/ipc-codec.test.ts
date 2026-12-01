import { describe, expect, it } from 'bun:test';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { IpcChannel } from '../src/transports/ipc/channel.js';
import { IpcFrameTooLargeError, NdjsonDecoder } from '../src/transports/ipc/codec.js';

function endpoint(name: string): string {
  const unique = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\klient-${name}-${unique}`
    : join(tmpdir(), `klient-${name}-${unique}.sock`);
}

describe('NdjsonDecoder framing', () => {
  it('merges the pending chunks once instead of once per socket read', () => {
    const frame = { type: 'result', id: 'x', data: '中文标题 · 🚀'.repeat(60_000) };
    const bytes = Buffer.from(`${JSON.stringify(frame)}\n`, 'utf8');
    expect(bytes.length).toBeGreaterThan(1_000_000);

    const originalConcat = Buffer.concat;
    let concatCalls = 0;
    (Buffer as unknown as { concat: typeof Buffer.concat }).concat = ((
      ...args: Parameters<typeof Buffer.concat>
    ) => {
      concatCalls += 1;
      return originalConcat(...args);
    }) as typeof Buffer.concat;

    try {
      const decoder = new NdjsonDecoder();
      const chunkSize = 64 * 1024;
      const frames = [];
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        frames.push(...decoder.push(bytes.subarray(offset, offset + chunkSize)));
      }
      expect(frames).toEqual([frame]);
      // One merge for the read that completes the line; the per-read merges of
      // the old buffer-concat-every-push decoder were quadratic.
      expect(concatCalls).toBeLessThanOrEqual(1);
    } finally {
      (Buffer as unknown as { concat: typeof Buffer.concat }).concat = originalConcat;
    }
  });

  it('still decodes a multi-byte character split across pushes', () => {
    const text = '中文标题 · emoji 🚀';
    const bytes = Buffer.from(`${JSON.stringify({ type: 'result', data: text })}\n`, 'utf8');
    let cut = -1;
    for (let i = 1; i < bytes.length; i += 1) {
      if (((bytes[i] as number) & 0xc0) === 0x80) {
        cut = i;
        break;
      }
    }
    expect(cut).toBeGreaterThan(0);

    const decoder = new NdjsonDecoder();
    expect(decoder.push(bytes.subarray(0, cut))).toEqual([]);
    const frames = decoder.push(bytes.subarray(cut));
    expect(frames).toEqual([{ type: 'result', data: text }]);
  });

  it('keeps delivering whole frames that follow an incomplete one', () => {
    const decoder = new NdjsonDecoder();
    expect(decoder.push(Buffer.from('{"type":"a"'))).toEqual([]);
    expect(decoder.push(Buffer.from('}\n{"type":"b"}\n{"type":"c"'))).toEqual([
      { type: 'a' },
      { type: 'b' },
    ]);
    expect(decoder.push(Buffer.from('}\n'))).toEqual([{ type: 'c' }]);
  });

  it('throws once a pending frame crosses the byte cap', () => {
    const decoder = new NdjsonDecoder({ maxFrameBytes: 1024 });
    expect(() => decoder.push(Buffer.alloc(512, 0x61))).not.toThrow();
    expect(() => decoder.push(Buffer.alloc(600, 0x61))).toThrow(IpcFrameTooLargeError);
  });

  it('does not charge completed frames against the cap', () => {
    const decoder = new NdjsonDecoder({ maxFrameBytes: 1024 });
    const line = `${JSON.stringify({ type: 'result', data: 'x'.repeat(100) })}\n`;
    const frames = [];
    for (let i = 0; i < 40; i += 1) {
      frames.push(...decoder.push(Buffer.from(line)));
    }
    expect(frames).toHaveLength(40);
  });
});

describe('ipc channel frame limit', () => {
  it('drops the connection when a frame exceeds the cap', async () => {
    const path = endpoint('frame-cap');
    let connected: (() => void) | undefined;
    const connectedPromise = new Promise<void>((resolve) => {
      connected = resolve;
    });
    let serverSocket: net.Socket | undefined;
    const server = net.createServer((socket) => {
      serverSocket = socket;
      socket.on('error', () => {
        /* the client destroys the socket on purpose */
      });
      connected?.();
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => {
        resolve();
      });
    });

    const channel = new IpcChannel({ socketPath: path, maxFrameBytes: 1024, callTimeoutMs: 2_000 });
    try {
      await connectedPromise;
      serverSocket?.write(Buffer.alloc(4096, 0x61));
      await new Promise((resolve) => setTimeout(resolve, 200));

      // The connection is torn down, so a later call fails fast instead of
      // hanging behind a peer that never completes a frame.
      await expect(channel.call({}, 'svc', 'method', [])).rejects.toThrow('ipc closed');
    } finally {
      await channel.close();
      serverSocket?.destroy();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  });
});
