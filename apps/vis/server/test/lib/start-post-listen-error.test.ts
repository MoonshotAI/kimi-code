import { describe, expect, it, mock } from 'bun:test';
import { EventEmitter } from 'node:events';

/**
 * Scenario: a runtime `error` on a vis server that is already listening.
 * Responsibilities: the start promise stays resolved, the error is reported on
 * stderr, and no later error crashes the process.
 * Wiring: `@hono/node-server` is replaced with a fake emitter so the listening
 * callback and post-listen errors can be driven; everything else is real.
 * Run: cd apps/vis/server && bun test --isolate test/lib/start-post-listen-error.test.ts
 */

interface FakeServer extends EventEmitter {
  close: (callback: (error?: Error) => void) => void;
}

let lastServer: FakeServer | undefined;

void mock.module('@hono/node-server', () => ({
  serve: (_options: unknown, listeningListener: (info: { port: number }) => void) => {
    const server = new EventEmitter() as FakeServer;
    server.close = (callback) => {
      callback();
    };
    lastServer = server;
    queueMicrotask(() => {
      listeningListener({ port: 4321 });
    });
    return server;
  },
}));

// Bun resolves a test file's static import graph before its own `mock.module`
// calls run, so the module under test is imported only after the mock exists.
const { startVisServer } = await import('../../src/start');

describe('startVisServer post-listen errors', () => {
  it('reports a runtime server error instead of swallowing it', async () => {
    const written: string[] = [];
    const originalWrite = process.stderr.write;
    process.stderr.write = ((chunk: string | Uint8Array): boolean => {
      written.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;

    try {
      const started = await startVisServer({ port: 0, homeDir: '/tmp/does-not-exist-home' });
      expect(started.port).toBe(4321);

      // Without a permanent listener the first error is consumed by the
      // startup `once` handler (a no-op on a settled promise) and the second
      // one is an unhandled 'error' event that takes the process down.
      lastServer?.emit('error', new Error('accept failed'));
      lastServer?.emit('error', new Error('accept failed again'));

      expect(written.join('')).toContain('accept failed');
      expect(written.join('')).toContain('accept failed again');
    } finally {
      process.stderr.write = originalWrite;
    }
  });
});
