import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createConnection, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { currentTarget } from '#/native/asset-utils';
import { NATIVE_ASSET_MANIFEST_VERSION, nativeAssetManifestKey } from '#/native/native-assets';
import { SUPERAGENT_DAEMON_ORIGIN } from '#/tui/constant/superagent';
import {
  openSuperAgentDaemon,
  resolveEmbeddedSuperAgentHostBinary,
  resolveSuperAgentHostBinary,
  superAgentHostEndpoint,
  superAgentHostKeyFile,
} from '#/tui/controllers/superagent-daemon';
import { SuperAgentRuntimeHost } from '#/tui/controllers/superagent-runtime';

const binary = resolveSuperAgentHostBinary();

const STUB_SOURCE = `const decoder = new TextDecoder();
let buffer = '';
for await (const chunk of Bun.stdin.stream()) {
  buffer += decoder.decode(chunk);
  let index;
  while ((index = buffer.indexOf('\\n')) >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (line.length === 0) continue;
    const request = JSON.parse(line);
    if (request.method === 'host.shutdown') process.exit(0);
    process.stdout.write(JSON.stringify({ id: request.id, ok: true, data: { method: request.method } }) + '\\n');
  }
}
`;

function reachable(endpoint: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection(endpoint);
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, 500);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

function pause(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

interface FakeHost {
  readonly port: number;
  readonly frames: Record<string, unknown>[];
  close(): Promise<void>;
}

function startFakeHost(): Promise<FakeHost> {
  return new Promise<FakeHost>((resolve) => {
    const frames: Record<string, unknown>[] = [];
    const sockets: Socket[] = [];
    const server = createServer((socket) => {
      sockets.push(socket);
      let buffer = '';
      socket.setEncoding('utf8');
      socket.on('error', () => {});
      socket.on('data', (chunk: string) => {
        buffer += chunk;
        let index = buffer.indexOf('\n');
        while (index >= 0) {
          const line = buffer.slice(0, index).trim();
          buffer = buffer.slice(index + 1);
          if (line.length > 0) {
            const frame = JSON.parse(line) as Record<string, unknown>;
            frames.push(frame);
            const data =
              frame['method'] === 'lease.acquire'
                ? { lease_id: 'lease-1', heartbeat_ms: 60_000 }
                : { method: frame['method'] };
            socket.write(JSON.stringify({ id: frame['id'], ok: true, data }) + '\n');
          }
          index = buffer.indexOf('\n');
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      resolve({
        port,
        frames,
        close: () =>
          new Promise<void>((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

function connectPort(port: number): Promise<Socket | undefined> {
  return new Promise<Socket | undefined>((resolve) => {
    const socket = createConnection({ port, host: '127.0.0.1' });
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(undefined);
    }, 2_000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('error', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
  });
}

describe('resolveEmbeddedSuperAgentHostBinary', () => {
  it('extracts the embedded host binary into the native cache', () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-superagent-embedded-'));
    const bunGlobal = globalThis as unknown as { __KIMI_BUN_ASSETS__?: Record<string, string> };
    const previousCacheDir = process.env['KIMI_CODE_CACHE_DIR'];
    try {
      const target = currentTarget();
      const bytes = Buffer.from('fake-host-binary');
      const assetKey = `native/${target}/runtime/superagent-host`;
      const binaryName =
        process.platform === 'win32' ? 'kimi-superagent-host.exe' : 'kimi-superagent-host';
      const manifest = {
        version: NATIVE_ASSET_MANIFEST_VERSION,
        target,
        packages: [],
        runtimeFiles: [
          {
            key: 'superagent-host',
            assetKey,
            relativePath: `runtime/superagent-host/${binaryName}`,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            mode: 0o755,
          },
        ],
      };
      const manifestPath = join(dir, 'manifest.json');
      const assetPath = join(dir, 'host.bin');
      writeFileSync(manifestPath, JSON.stringify(manifest));
      writeFileSync(assetPath, bytes);
      bunGlobal.__KIMI_BUN_ASSETS__ = {
        [nativeAssetManifestKey(target)]: manifestPath,
        [assetKey]: assetPath,
      };
      process.env['KIMI_CODE_CACHE_DIR'] = join(dir, 'cache');

      const resolved = resolveEmbeddedSuperAgentHostBinary();

      expect(resolved).toBeDefined();
      expect(existsSync(resolved ?? '')).toBe(true);
      expect(readFileSync(resolved ?? '', 'utf-8')).toBe('fake-host-binary');
      if (process.platform !== 'win32') {
        expect(statSync(resolved ?? '').mode & 0o111).toBeGreaterThan(0);
      }
    } finally {
      delete bunGlobal.__KIMI_BUN_ASSETS__;
      if (previousCacheDir === undefined) delete process.env['KIMI_CODE_CACHE_DIR'];
      else process.env['KIMI_CODE_CACHE_DIR'] = previousCacheDir;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns undefined when nothing is embedded', () => {
    expect(resolveEmbeddedSuperAgentHostBinary()).toBeUndefined();
  });
});

describe('superAgentHostEndpoint', () => {
  it('gives every repository its own endpoint', () => {
    const a = superAgentHostEndpoint('/home/kimi', '/repos/a');
    const b = superAgentHostEndpoint('/home/kimi', '/repos/b');

    expect(a).not.toBe(b);
  });

  it('gives two windows on the same repository the same endpoint', () => {
    expect(superAgentHostEndpoint('/home/kimi', '/repos/a')).toBe(
      superAgentHostEndpoint('/home/kimi', '/repos/a'),
    );
  });

  it('still separates different home directories', () => {
    expect(superAgentHostEndpoint('/home/one', '/repos/a')).not.toBe(
      superAgentHostEndpoint('/home/two', '/repos/a'),
    );
  });
});

function overlongFrameIsDropped(endpoint: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection(endpoint);
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, 20_000);
    let answered = false;
    socket.on('connect', () => {
      const chunk = 'x'.repeat(64 * 1024);
      let written = 0;
      const pump = (): void => {
        while (written < 5 * 1024 * 1024) {
          written += chunk.length;
          if (!socket.write(chunk)) {
            socket.once('drain', pump);
            return;
          }
        }
      };
      pump();
    });
    socket.on('data', () => {
      answered = true;
    });
    const settle = (): void => {
      clearTimeout(timer);
      resolve(!answered);
    };
    socket.on('close', settle);
    socket.on('error', settle);
  });
}

function firstFrameFor(endpoint: string, payload: string): Promise<Record<string, unknown> | undefined> {
  return new Promise<Record<string, unknown> | undefined>((resolve) => {
    const socket = createConnection(endpoint);
    let buffer = '';
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(undefined);
    }, 5_000);
    socket.setEncoding('utf8');
    socket.on('connect', () => {
      socket.write(`${payload}\n`);
    });
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      const index = buffer.indexOf('\n');
      if (index < 0) return;
      clearTimeout(timer);
      socket.destroy();
      try {
        resolve(JSON.parse(buffer.slice(0, index)) as Record<string, unknown>);
      } catch {
        resolve(undefined);
      }
    });
    socket.on('error', () => {
      clearTimeout(timer);
      resolve(undefined);
    });
  });
}

describe('daemon control channel', () => {
  it('releases the lease before the connection closes and signs every frame', async () => {
    const host = await startFakeHost();
    const dir = mkdtempSync(join(tmpdir(), 'kimi-superagent-release-'));
    try {
      mkdirSync(join(dir, 'superagent'), { recursive: true });
      writeFileSync(superAgentHostKeyFile(dir, dir), 'host-key');
      const handle = await openSuperAgentDaemon({
        homeDir: dir,
        workDir: () => dir,
        binaryPath: process.execPath,
        connect: () => connectPort(host.port),
      });
      expect(handle).toBeDefined();

      await handle?.close();
      await pause(50);

      expect(host.frames.map((frame) => frame['method'])).toEqual([
        'lease.acquire',
        'superagent.status',
        'lease.release',
      ]);
      expect(host.frames.every((frame) => frame['auth'] === 'host-key')).toBe(true);
    } finally {
      await host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('spawns once while the host stays unreachable', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kimi-superagent-cooldown-'));
    try {
      let spawns = 0;
      const options = {
        homeDir: dir,
        workDir: () => dir,
        binaryPath: process.execPath,
        spawn: () => {
          spawns += 1;
        },
        connect: () => Promise.resolve(undefined),
        wait: () => Promise.resolve(),
      };

      expect(await openSuperAgentDaemon(options)).toBeUndefined();
      expect(await openSuperAgentDaemon(options)).toBeUndefined();
      expect(spawns).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('SuperAgentRuntimeHost.start', () => {
  it('never rejects when opening the background host throws', async () => {
    const problems: string[] = [];
    const host = new SuperAgentRuntimeHost({
      harness: undefined,
      workDir: () => '/repo',
      warmConfig: () => Promise.resolve({}),
      flagEnabled: () => true,
      openDaemon: () => {
        throw new Error('spawn failed');
      },
      onProblem: (message) => {
        problems.push(message);
      },
    });

    await host.start();

    expect(problems).toHaveLength(1);
  });
});

describe.skipIf(binary === undefined)('openSuperAgentDaemon', () => {
  it(
    'stays up while a window holds a lease and stops after the last one',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'kimi-superagent-daemon-'));
      const handles: { close(): Promise<void> }[] = [];
      try {
        const stub = join(dir, 'stub.mjs');
        writeFileSync(stub, STUB_SOURCE);
        const endpoint = superAgentHostEndpoint(dir, dir);
        const options = {
          homeDir: dir,
          workDir: () => dir,
          binaryPath: binary,
          childArgv: [process.execPath, stub],
        };

        const first = await openSuperAgentDaemon(options);
        expect(first).toBeDefined();
        handles.push(first as { close(): Promise<void> });
        expect(first?.client.origin).toBe(SUPERAGENT_DAEMON_ORIGIN);
        const status = (await first?.client.status()) as { readonly method?: string } | undefined;
        expect(status?.method).toBe('superagent.status');

        const second = await openSuperAgentDaemon(options);
        expect(second).toBeDefined();
        handles.push(second as { close(): Promise<void> });

        await first?.close();
        handles.shift();
        await pause(500);
        expect(await reachable(endpoint)).toBe(true);
        const afterOne = (await second?.client.status()) as
          | { readonly method?: string }
          | undefined;
        expect(afterOne?.method).toBe('superagent.status');

        await second?.close();
        handles.pop();
        let gone = false;
        for (let attempt = 0; attempt < 80 && !gone; attempt += 1) {
          await pause(250);
          gone = !(await reachable(endpoint));
        }
        expect(gone).toBe(true);
      } finally {
        for (const handle of handles) await handle.close().catch(() => undefined);
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    60_000,
  );

  it(
    'refuses a frame without the host key and drops an overlong frame',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'kimi-superagent-host-auth-'));
      let handle: { close(): Promise<void> } | undefined;
      const endpoint = superAgentHostEndpoint(dir, dir);
      try {
        const stub = join(dir, 'stub.mjs');
        writeFileSync(stub, STUB_SOURCE);

        const opened = await openSuperAgentDaemon({
          homeDir: dir,
          workDir: () => dir,
          binaryPath: binary,
          childArgv: [process.execPath, stub],
        });
        expect(opened).toBeDefined();
        handle = opened as { close(): Promise<void> };

        const denied = await firstFrameFor(endpoint, JSON.stringify({ id: 99, method: 'host.status' }));
        expect(denied?.['ok']).toBe(false);
        expect((denied?.['error'] as { code?: string } | undefined)?.code).toBe('unauthorized');

        expect(await overlongFrameIsDropped(endpoint)).toBe(true);
      } finally {
        await handle?.close().catch(() => undefined);
        for (let attempt = 0; attempt < 60 && (await reachable(endpoint)); attempt += 1) {
          await pause(250);
        }
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      }
    },
    60_000,
  );
});
