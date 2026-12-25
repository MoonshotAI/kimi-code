import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { holdCacheLease, pruneOtherVersionCaches } from '#/native/cache-prune';
import {
  pruneOtherVersionCachesForCurrent,
  getNativePackageRoot,
  NATIVE_ASSET_MANIFEST_VERSION,
  type NativeAssetManifest,
  type NativeAssetSource,
} from '#/native/native-assets';
import {
  getNativeWebAssetsDir,
  WEB_ASSET_MANIFEST_VERSION,
  type WebAssetManifest,
} from '#/native/web-assets';

const TARGET = 'test-target';
const DAY_MS = 24 * 60 * 60 * 1000;
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

function sha256(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function release(version: string): {
  manifest: NativeAssetManifest;
  webManifest: WebAssetManifest;
  source: NativeAssetSource;
} {
  const nativeBytes = `native module of ${version}`;
  const webBytes = `<html>${version}</html>`;
  const manifest: NativeAssetManifest = {
    version: NATIVE_ASSET_MANIFEST_VERSION,
    target: TARGET,
    packages: [
      {
        name: 'fake-native',
        root: 'node_modules/fake-native',
        files: [
          {
            assetKey: 'native/addon.node',
            relativePath: 'node_modules/fake-native/addon.node',
            sha256: sha256(nativeBytes),
          },
        ],
      },
    ],
  };
  const webManifest: WebAssetManifest = {
    version: WEB_ASSET_MANIFEST_VERSION,
    target: TARGET,
    root: 'web-dist',
    files: [{ assetKey: 'web/index.html', relativePath: 'index.html', sha256: sha256(webBytes) }],
  };
  const assets = new Map<string, Buffer>([
    ['native/addon.node', Buffer.from(nativeBytes)],
    ['web/index.html', Buffer.from(webBytes)],
  ]);
  return {
    manifest,
    webManifest,
    source: {
      getAssetKeys: () => [...assets.keys()],
      getRawAsset: (assetKey) => {
        const asset = assets.get(assetKey);
        if (asset === undefined) throw new Error(`missing test asset: ${assetKey}`);
        return asset;
      },
    },
  };
}

describe('cache of other CLI versions', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'kimi-cache-prune-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  function unit(kind: 'native' | 'web', version: string, target = TARGET): string {
    return join(root, kind, version, target);
  }

  function lastUsed(path: string, daysAgo: number): void {
    const at = new Date(Date.now() - daysAgo * DAY_MS);
    utimesSync(path, at, at);
  }

  function runVersion(version: string, { web = true }: { web?: boolean } = {}): string | null {
    const { manifest, webManifest, source } = release(version);
    const packageRoot = getNativePackageRoot('fake-native', { source, manifest, cacheBase: root, version });
    expect(packageRoot).not.toBeNull();
    if (!web) return null;
    return getNativeWebAssetsDir({ source, manifest: webManifest, cacheBase: root, version });
  }

  function exited(webDir: string | null): void {
    rmSync(join(dirname(webDir!), '.in-use'), { recursive: true });
  }

  async function startVersion(version: string): Promise<void> {
    const { manifest, source } = release(version);
    await pruneOtherVersionCachesForCurrent({ source, manifest, cacheBase: root, version });
  }

  function makeUnit(kind: 'native' | 'web', version: string, daysAgo: number, target = TARGET): string {
    const path = unit(kind, version, target);
    mkdirSync(join(path, HASH_A, 'payload'), { recursive: true });
    writeFileSync(join(path, HASH_A, 'payload', 'file.bin'), version);
    lastUsed(path, daysAgo);
    return path;
  }

  function prune(version: string, overrides: Partial<Parameters<typeof pruneOtherVersionCaches>[0]> = {}) {
    return pruneOtherVersionCaches({ cacheBase: root, version, target: TARGET, ...overrides });
  }

  it('removes what earlier versions unpacked once the CLI has been upgraded past them', async () => {
    const versions = ['2.8.0', '2.9.0', '2.10.0', '2.11.0'];
    for (const [index, version] of versions.entries()) {
      exited(runVersion(version));
      lastUsed(unit('native', version), (versions.length - index) * 30);
      lastUsed(unit('web', version), (versions.length - index) * 30);
    }
    runVersion('2.12.0');

    await startVersion('2.12.0');

    expect(readdirSync(join(root, 'native')).toSorted()).toEqual(['2.11.0', '2.12.0']);
    expect(readdirSync(join(root, 'web')).toSorted()).toEqual(['2.11.0', '2.12.0']);
  });

  it('keeps every version that was used in the last seven days', async () => {
    const stale = makeUnit('native', '1.0.0', 8);
    const recent = makeUnit('native', '1.1.0', 6);
    const previous = makeUnit('native', '1.2.0', 1);

    const result = await prune('2.0.0');

    expect(existsSync(stale)).toBe(false);
    expect(existsSync(recent)).toBe(true);
    expect(existsSync(previous)).toBe(true);
    expect(result.removed).toEqual([stale]);
    expect(result.kept).toEqual([
      { path: previous, reason: 'previous' },
      { path: recent, reason: 'recent' },
    ]);
  });

  it('counts a start of the CLI as a use of its version', async () => {
    runVersion('1.0.0', { web: false });
    lastUsed(unit('native', '1.0.0'), 60);
    makeUnit('native', '1.1.0', 1);

    await startVersion('1.0.0');
    await prune('2.0.0');

    expect(existsSync(unit('native', '1.0.0'))).toBe(true);
  });

  it('keeps the web UI of an older version while a kimi web process still serves it', async () => {
    const served = runVersion('1.0.0');
    expect(served).not.toBeNull();
    lastUsed(unit('web', '1.0.0'), 60);
    makeUnit('web', '1.1.0', 1);

    const result = await prune('2.0.0');

    expect(readFileSync(join(served!, 'index.html'), 'utf-8')).toBe('<html>1.0.0</html>');
    expect(result.kept).toContainEqual({ path: unit('web', '1.0.0'), reason: 'in-use' });

    await prune('2.0.0', { isProcessAlive: () => false });
    expect(existsSync(unit('web', '1.0.0'))).toBe(false);
  });

  it('keeps a version that a process on another machine holds', async () => {
    const held = makeUnit('web', '1.0.0', 60);
    makeUnit('web', '1.1.0', 1);
    mkdirSync(join(held, HASH_A, '.in-use'));
    writeFileSync(join(held, HASH_A, '.in-use', '4242'), 'another-host\n');

    await prune('2.0.0', { hostname: 'this-host', isProcessAlive: () => false });

    expect(existsSync(held)).toBe(true);
  });

  it('drops the leases of processes that are gone when a new process takes one', () => {
    const hashDir = join(unit('web', '1.0.0'), HASH_A);
    mkdirSync(join(hashDir, '.in-use'), { recursive: true });
    writeFileSync(join(hashDir, '.in-use', '2147483646'), `${hostname()}\n`);
    writeFileSync(join(hashDir, '.in-use', '2147483645'), 'another-host\n');

    holdCacheLease(hashDir);

    expect(readdirSync(join(hashDir, '.in-use')).toSorted()).toEqual(['2147483645', String(process.pid)].toSorted());
  });

  it('leaves a folder alone when it holds anything the CLI did not unpack', async () => {
    const odd = makeUnit('native', '1.0.0', 60);
    writeFileSync(join(odd, 'notes.txt'), 'mine');
    const named = makeUnit('native', '1.1.0', 60);
    mkdirSync(join(named, 'not-a-hash'));
    makeUnit('native', '1.2.0', 1);

    const result = await prune('2.0.0');

    expect(existsSync(join(odd, 'notes.txt'))).toBe(true);
    expect(existsSync(named)).toBe(true);
    expect(result.removed).toEqual([]);
  });

  it('removes only the folders of its own platform', async () => {
    const mine = makeUnit('native', '1.0.0', 60);
    const theirs = makeUnit('native', '1.0.0', 60, 'other-target');
    makeUnit('native', '1.1.0', 1);

    await prune('2.0.0');

    expect(existsSync(mine)).toBe(false);
    expect(existsSync(theirs)).toBe(true);
  });

  it('does not follow a link in place of a version folder', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'kimi-cache-prune-outside-'));
    try {
      mkdirSync(join(outside, TARGET, HASH_A), { recursive: true });
      writeFileSync(join(outside, TARGET, HASH_A, 'keep.txt'), 'keep');
      lastUsed(join(outside, TARGET), 60);
      mkdirSync(join(root, 'native'), { recursive: true });
      symlinkSync(outside, join(root, 'native', '1.0.0'), 'junction');
      makeUnit('native', '1.1.0', 1);

      await prune('2.0.0');

      expect(existsSync(join(outside, TARGET, HASH_A, 'keep.txt'))).toBe(true);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'deletes nothing of a version whose folder cannot be moved aside',
    async () => {
      const locked = makeUnit('native', '1.0.0', 60);
      makeUnit('native', '1.1.0', 1);
      chmodSync(dirname(locked), 0o555);
      try {
        const result = await prune('2.0.0');

        expect(readFileSync(join(locked, HASH_A, 'payload', 'file.bin'), 'utf-8')).toBe('1.0.0');
        expect(result.kept).toContainEqual({ path: locked, reason: 'busy' });
        expect(result.removed).toEqual([]);
      } finally {
        chmodSync(dirname(locked), 0o755);
      }
    },
  );

  it('finishes a removal that an earlier process did not complete', async () => {
    const leftover = join(root, 'web', '.removing-1.0.0-test-target-123-456');
    mkdirSync(join(leftover, HASH_B, 'web-dist'), { recursive: true });
    writeFileSync(join(leftover, HASH_B, 'web-dist', 'index.html'), 'old');

    await prune('2.0.0');

    expect(existsSync(leftover)).toBe(false);
  });

  it('lets a still running older version unpack its files again', async () => {
    runVersion('1.0.0', { web: false });
    lastUsed(unit('native', '1.0.0'), 60);
    makeUnit('native', '1.1.0', 1);
    await prune('2.0.0');
    expect(existsSync(unit('native', '1.0.0'))).toBe(false);

    const { manifest, source } = release('1.0.0');
    const packageRoot = getNativePackageRoot('fake-native', { source, manifest, cacheBase: root, version: '1.0.0' });

    expect(readFileSync(join(packageRoot!, 'addon.node'), 'utf-8')).toBe('native module of 1.0.0');
  });
});
