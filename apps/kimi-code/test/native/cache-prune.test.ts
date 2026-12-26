import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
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

  function seenUnused(path: string, daysAgo: number): void {
    const dirTimes = statSync(path);
    const stamp = join(path, '.unused-since');
    writeFileSync(stamp, '');
    lastUsed(stamp, daysAgo);
    utimesSync(path, dirTimes.atime, dirTimes.mtime);
  }

  function makeUnit(
    kind: 'native' | 'web',
    version: string,
    daysAgo: number,
    { target = TARGET, seenDaysAgo = 8 as number | null } = {},
  ): string {
    const path = unit(kind, version, target);
    mkdirSync(join(path, HASH_A, 'payload'), { recursive: true });
    writeFileSync(join(path, HASH_A, 'payload', 'file.bin'), version);
    lastUsed(path, daysAgo);
    if (seenDaysAgo !== null) seenUnused(path, seenDaysAgo);
    return path;
  }

  function prune(version: string, overrides: Partial<Parameters<typeof pruneOtherVersionCaches>[0]> = {}) {
    return pruneOtherVersionCaches({ cacheBase: root, version, target: TARGET, ...overrides });
  }

  it('removes what earlier versions unpacked a week after the CLI was upgraded past them', async () => {
    const versions = ['2.8.0', '2.9.0', '2.10.0', '2.11.0'];
    for (const [index, version] of versions.entries()) {
      exited(runVersion(version));
      lastUsed(unit('native', version), (versions.length - index) * 30);
      lastUsed(unit('web', version), (versions.length - index) * 30);
    }
    runVersion('2.12.0');

    await startVersion('2.12.0');
    expect(readdirSync(join(root, 'native')).toSorted()).toEqual([...versions, '2.12.0'].toSorted());
    expect(readdirSync(join(root, 'web')).toSorted()).toEqual([...versions, '2.12.0'].toSorted());

    for (const version of versions.slice(0, -1)) {
      seenUnused(unit('native', version), 8);
      seenUnused(unit('web', version), 8);
    }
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

  it('counts a start of kimi web as a use of its version', async () => {
    exited(runVersion('1.0.0'));
    lastUsed(unit('web', '1.0.0'), 60);
    seenUnused(unit('web', '1.0.0'), 8);
    makeUnit('web', '1.1.0', 1);

    const served = runVersion('1.0.0');
    exited(served);
    await prune('2.0.0');

    expect(readFileSync(join(served!, 'index.html'), 'utf-8')).toBe('<html>1.0.0</html>');
  });

  it('keeps the web UI of an older version while a kimi web process still serves it', async () => {
    const served = runVersion('1.0.0');
    expect(served).not.toBeNull();
    lastUsed(unit('web', '1.0.0'), 60);
    makeUnit('web', '1.1.0', 1);

    const result = await prune('2.0.0');

    expect(readFileSync(join(served!, 'index.html'), 'utf-8')).toBe('<html>1.0.0</html>');
    expect(result.kept).toContainEqual({ path: unit('web', '1.0.0'), reason: 'in-use' });

    seenUnused(unit('web', '1.0.0'), 8);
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
    const theirs = makeUnit('native', '1.0.0', 60, { target: 'other-target' });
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
      seenUnused(join(outside, TARGET), 8);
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

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'deletes nothing of a version when one of its files cannot be opened for writing',
    async () => {
      const held = makeUnit('native', '1.0.0', 60);
      writeFileSync(join(held, HASH_A, 'payload', 'other.bin'), 'other');
      chmodSync(join(held, HASH_A, 'payload', 'file.bin'), 0o444);
      makeUnit('native', '1.1.0', 1);

      const result = await prune('2.0.0');

      expect(readdirSync(join(held, HASH_A, 'payload')).toSorted()).toEqual(['file.bin', 'other.bin']);
      expect(result.kept).toContainEqual({ path: held, reason: 'busy' });
    },
  );

  it('finishes a removal that an earlier process did not complete', async () => {
    const leftover = join(root, 'web', '.removing-1.0.0-test-target-123-456');
    mkdirSync(join(leftover, HASH_B, 'web-dist'), { recursive: true });
    writeFileSync(join(leftover, HASH_B, 'web-dist', 'index.html'), 'old');

    await prune('2.0.0');

    expect(existsSync(leftover)).toBe(false);
  });

  it('waits seven days from the first time it sees an unused version before removing it', async () => {
    const old = makeUnit('web', '1.0.0', 30, { seenDaysAgo: null });
    const previous = makeUnit('web', '1.1.0', 20, { seenDaysAgo: null });

    const first = await prune('2.0.0');

    expect(readFileSync(join(old, HASH_A, 'payload', 'file.bin'), 'utf-8')).toBe('1.0.0');
    expect(first.removed).toEqual([]);
    expect(first.kept).toEqual([
      { path: previous, reason: 'previous' },
      { path: old, reason: 'first-seen' },
    ]);

    const sixDaysLater = await prune('2.0.0', { now: Date.now() + 6 * DAY_MS });
    expect(sixDaysLater.kept).toEqual(first.kept);

    const eightDaysLater = await prune('2.0.0', { now: Date.now() + 8 * DAY_MS });
    expect(eightDaysLater.removed).toEqual([old]);
    expect(existsSync(previous)).toBe(true);
  });

  it('keeps the web UI of a version released before leases existed when its server has just started', async () => {
    const served = runVersion('1.0.0');
    exited(served);
    lastUsed(unit('web', '1.0.0'), 30);
    makeUnit('web', '1.5.0', 1);

    await prune('2.0.0');

    expect(readFileSync(join(served!, 'index.html'), 'utf-8')).toBe('<html>1.0.0</html>');
  });

  it('puts a version back when a process takes it into use while it is being moved aside', async () => {
    const taken = makeUnit('web', '1.0.0', 60);
    makeUnit('web', '1.1.0', 1);
    mkdirSync(join(taken, HASH_A, '.in-use'));
    writeFileSync(join(taken, HASH_A, '.in-use', '4242'), `${hostname()}\n`);
    let checks = 0;

    const result = await prune('2.0.0', { isProcessAlive: () => (checks += 1) > 2 });

    expect(checks).toBe(3);
    expect(readFileSync(join(taken, HASH_A, 'payload', 'file.bin'), 'utf-8')).toBe('1.0.0');
    expect(result.kept).toContainEqual({ path: taken, reason: 'in-use' });
    expect(readdirSync(join(root, 'web')).toSorted()).toEqual(['1.0.0', '1.1.0']);
  });

  it('does not move a version aside when a process took it into use while its files were being checked', async () => {
    const taken = makeUnit('web', '1.0.0', 60);
    makeUnit('web', '1.1.0', 1);
    mkdirSync(join(taken, HASH_A, '.in-use'));
    writeFileSync(join(taken, HASH_A, '.in-use', '4242'), `${hostname()}\n`);
    let checks = 0;

    const result = await prune('2.0.0', { isProcessAlive: () => (checks += 1) > 1 });

    expect(checks).toBe(2);
    expect(result.kept).toContainEqual({ path: taken, reason: 'in-use' });
    expect(readFileSync(join(taken, HASH_A, 'payload', 'file.bin'), 'utf-8')).toBe('1.0.0');
  });

  it('unpacks the web UI again when its folder was moved aside while kimi web was starting', () => {
    const pages = { 'index.html': '<html>1</html>', 'assets/a.js': 'a', 'assets/b.js': 'b' };
    const webManifest: WebAssetManifest = {
      version: WEB_ASSET_MANIFEST_VERSION,
      target: TARGET,
      root: 'web-dist',
      files: Object.entries(pages).map(([relativePath, content]) => ({
        assetKey: relativePath,
        relativePath,
        sha256: sha256(content),
      })),
    };
    let movedAside = false;
    const source: NativeAssetSource = {
      getAssetKeys: () => Object.keys(pages),
      getRawAsset: (assetKey) => {
        if (assetKey === 'assets/b.js' && !movedAside) {
          movedAside = true;
          renameSync(unit('web', '1.0.0'), join(root, 'web', '.removing-1.0.0-test-target-1-1'));
        }
        return Buffer.from(pages[assetKey as keyof typeof pages]);
      },
    };

    const dir = getNativeWebAssetsDir({ source, manifest: webManifest, cacheBase: root, version: '1.0.0' });

    expect(movedAside).toBe(true);
    for (const [relativePath, content] of Object.entries(pages)) {
      expect(readFileSync(join(dir!, relativePath), 'utf-8')).toBe(content);
    }
    expect(readdirSync(join(dirname(dir!), '.in-use'))).toEqual([String(process.pid)]);
  });

  function countedWeb(pages: Record<string, string>, onRead?: (assetKey: string, reads: number) => void) {
    const reads: Record<string, number> = {};
    const webManifest: WebAssetManifest = {
      version: WEB_ASSET_MANIFEST_VERSION,
      target: TARGET,
      root: 'web-dist',
      files: Object.entries(pages).map(([relativePath, content]) => ({
        assetKey: relativePath,
        relativePath,
        sha256: sha256(content),
      })),
    };
    const source: NativeAssetSource = {
      getAssetKeys: () => Object.keys(pages),
      getRawAsset: (assetKey) => {
        reads[assetKey] = (reads[assetKey] ?? 0) + 1;
        onRead?.(assetKey, reads[assetKey]);
        return Buffer.from(pages[assetKey]!);
      },
    };
    return { reads, options: { source, manifest: webManifest, cacheBase: root, version: '1.0.0' } };
  }

  it('starts kimi web after three unpacking passes when the lease can never be written', () => {
    const pages = { 'index.html': '<html>1</html>', 'assets/a.js': 'a' };
    const { reads, options } = countedWeb(pages);
    const hashDir = dirname(getNativeWebAssetsDir(options)!);
    rmSync(join(hashDir, '.in-use'), { recursive: true });
    writeFileSync(join(hashDir, '.in-use'), 'in the way');
    reads['index.html'] = 0;
    reads['assets/a.js'] = 0;

    const dir = getNativeWebAssetsDir(options);

    expect(reads).toEqual({ 'index.html': 3, 'assets/a.js': 3 });
    expect(readFileSync(join(dir!, 'index.html'), 'utf-8')).toBe('<html>1</html>');
    expect(readFileSync(join(dir!, 'assets/a.js'), 'utf-8')).toBe('a');
  });

  it('unpacks the web UI again after a pass that failed', () => {
    const pages = { 'index.html': '<html>1</html>', 'assets/a.js': 'a' };
    const { reads, options } = countedWeb(pages, (assetKey, count) => {
      if (assetKey === 'assets/a.js' && count === 1) throw new Error('the folder went away');
    });

    const dir = getNativeWebAssetsDir(options);

    expect(reads).toEqual({ 'index.html': 2, 'assets/a.js': 2 });
    expect(readFileSync(join(dir!, 'assets/a.js'), 'utf-8')).toBe('a');
  });

  it('does not try again when a page fails its checksum', () => {
    const { reads, options } = countedWeb({ 'index.html': '<html>1</html>' });
    const tampered = {
      ...options,
      manifest: { ...options.manifest, files: [{ ...options.manifest.files[0]!, sha256: sha256('something else') }] },
    };

    expect(() => getNativeWebAssetsDir(tampered)).toThrow('checksum mismatch');
    expect(reads).toEqual({ 'index.html': 1 });
  });

  it('never removes the folder of the version that is running, however long it has gone unused', async () => {
    const current = makeUnit('native', '2.0.0', 90);
    const currentWeb = makeUnit('web', '2.0.0', 90);
    makeUnit('native', '1.1.0', 10);
    makeUnit('web', '1.1.0', 10);

    const result = await prune('2.0.0');

    expect(existsSync(join(current, HASH_A, 'payload', 'file.bin'))).toBe(true);
    expect(existsSync(join(currentWeb, HASH_A, 'payload', 'file.bin'))).toBe(true);
    expect(result.removed).toEqual([]);
  });

  it('leaves a half-removed folder alone while a process still holds it', async () => {
    const leftover = join(root, 'web', '.removing-1.0.0-test-target-123-456');
    mkdirSync(join(leftover, HASH_B, '.in-use'), { recursive: true });
    writeFileSync(join(leftover, HASH_B, '.in-use', String(process.pid)), `${hostname()}\n`);

    await prune('2.0.0');

    expect(existsSync(leftover)).toBe(true);
  });

  it('treats the files a file manager drops into folders as not being there', async () => {
    const old = makeUnit('native', '1.0.0', 60);
    writeFileSync(join(old, '.DS_Store'), '');
    writeFileSync(join(dirname(old), '.DS_Store'), '');
    lastUsed(old, 60);
    makeUnit('native', '1.1.0', 1);

    await prune('2.0.0');

    expect(readdirSync(join(root, 'native'))).toEqual(['1.1.0']);
  });

  it('clears away version folders that were left empty, but not ones that are new', async () => {
    const abandoned = join(root, 'native', '1.0.0');
    const fresh = join(root, 'native', '1.1.0');
    mkdirSync(abandoned, { recursive: true });
    mkdirSync(fresh);
    lastUsed(abandoned, 30);

    await prune('2.0.0');

    expect(readdirSync(join(root, 'native'))).toEqual(['1.1.0']);
  });

  it('lets a still running older version unpack its files again', async () => {
    runVersion('1.0.0', { web: false });
    lastUsed(unit('native', '1.0.0'), 60);
    makeUnit('native', '1.1.0', 1);
    seenUnused(unit('native', '1.0.0'), 8);
    await prune('2.0.0');
    expect(existsSync(unit('native', '1.0.0'))).toBe(false);

    const { manifest, source } = release('1.0.0');
    const packageRoot = getNativePackageRoot('fake-native', { source, manifest, cacheBase: root, version: '1.0.0' });

    expect(readFileSync(join(packageRoot!, 'addon.node'), 'utf-8')).toBe('native module of 1.0.0');
  });
});
