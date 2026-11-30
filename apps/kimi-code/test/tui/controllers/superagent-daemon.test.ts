import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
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
} from '#/tui/controllers/superagent-daemon';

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
        rmSync(dir, { recursive: true, force: true });
      }
    },
    60_000,
  );
});
