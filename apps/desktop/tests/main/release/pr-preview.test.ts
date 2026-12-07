import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { appMock, ipcMainMock, menuMock } = vi.hoisted(() => ({
  appMock: {
    isPackaged: true,
    getVersion: vi.fn(() => '1.6.0-canary.42'),
    getPath: vi.fn(() => '/tmp/unused'),
    getAppPath: vi.fn(() => '/app/asar'),
    getLocale: vi.fn(() => 'zh-CN'),
    whenReady: vi.fn(() => Promise.resolve()),
    relaunch: vi.fn(),
    exit: vi.fn(),
    dock: { setMenu: vi.fn() },
  },
  ipcMainMock: {
    on: vi.fn(),
  },
  menuMock: {
    setApplicationMenu: vi.fn(),
    buildFromTemplate: vi.fn(() => ({ items: [] })),
  },
}));

vi.mock('electron', () => ({
  app: appMock,
  ipcMain: ipcMainMock,
  Menu: menuMock,
  MenuItem: class {
    options: unknown;
    constructor(options: unknown) {
      this.options = options;
    }
  },
}));

import { computeNativeSourceHash } from '../../../scripts/pr-preview-compat.mjs';
import { stagePrPreviewPackage } from '../../../scripts/stage-pr-preview-package.mjs';
import { parsePrNumberInput, type HostCompatFingerprint, type PrPreviewManifest } from '../../../src/shared/pr-preview';
import { extractNpmTarballToDirectory } from '../../../src/main/release/pr-preview-tgz';
import {
  getPrPreviewRuntimeContext,
  resolvePrPreviewNativeResource,
  resolvePrPreviewRendererDistRoot,
  setPrPreviewRuntimeContext,
} from '../../../src/main/release/pr-preview-runtime';
import {
  prPreviewBundleDir,
  pruneCachedBundlesSync,
  readPersistedPrPreviewState,
  writePersistedPrPreviewState,
} from '../../../src/main/release/pr-preview-state';
import { bootActivePrPreview } from '../../../src/main/release/pr-preview-boot';
import {
  exitPrPreview,
  getPrPreviewState,
  startPrPreview,
} from '../../../src/main/release/pr-preview';

const SHA_A = '90c8b741228f670ec739a902b9c2f4d7c094391c';
const SHA_B = 'abcdef0123456789abcdef0123456789abcdef01';
const SHA_C = '1111111111111111111111111111111111111111';
const SHA_D = '2222222222222222222222222222222222222222';

const BASE_COMPAT: HostCompatFingerprint = {
  desktopVersion: '1.6.0',
  electronVersion: '45.1.0',
  electronMajor: 45,
  nodePtyVersion: '1.1.0',
  nativeSourceHash: 'native-hash-base',
  windowsBashLockHash: 'win-bash-hash-base',
};

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

interface TarTestEntry {
  path: string;
  content?: Buffer | string;
  mode?: number;
  typeFlag?: string;
  usePax?: boolean;
}

function writeOctalField(header: Buffer, offset: number, length: number, value: number): void {
  const encoded = value.toString(8).padStart(length - 1, '0');
  header.write(encoded, offset, length - 1, 'ascii');
  header[offset + length - 1] = 0;
}

function buildTarHeader(name: string, size: number, mode: number, typeFlag: string): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(name.slice(0, 100), 0, 'utf8');
  writeOctalField(header, 100, 8, mode);
  writeOctalField(header, 108, 8, 0);
  writeOctalField(header, 116, 8, 0);
  writeOctalField(header, 124, 12, size);
  writeOctalField(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = typeFlag.charCodeAt(0);
  header.write('ustar', 257, 'ascii');
  header.write('00', 263, 'ascii');
  let checksum = 0;
  for (let i = 0; i < 512; i += 1) checksum += header[i]!;
  const chkStr = checksum.toString(8).padStart(6, '0');
  header.write(chkStr, 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function buildPaxRecord(key: string, value: string): Buffer {
  const suffix = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(suffix, 'utf8') + 2;
  while (Buffer.byteLength(`${len}${suffix}`, 'utf8') !== len) {
    len = Buffer.byteLength(`${len}${suffix}`, 'utf8');
  }
  return Buffer.from(`${len}${suffix}`, 'utf8');
}

function createTgzFromEntries(entries: TarTestEntry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const typeFlag = entry.typeFlag ?? '0';
    const data =
      entry.content === undefined
        ? Buffer.alloc(0)
        : typeof entry.content === 'string'
          ? Buffer.from(entry.content, 'utf8')
          : entry.content;
    const mode = entry.mode ?? 0o644;

    if (entry.usePax || Buffer.byteLength(entry.path, 'utf8') > 99) {
      const paxPayload = buildPaxRecord('path', entry.path);
      blocks.push(buildTarHeader('PaxHeader/entry', paxPayload.length, 0o644, 'x'));
      blocks.push(paxPayload);
      const rem = paxPayload.length % 512;
      if (rem !== 0) blocks.push(Buffer.alloc(512 - rem, 0));
    }

    blocks.push(buildTarHeader(entry.path.slice(0, 99), data.length, mode, typeFlag));
    if (data.length > 0) {
      blocks.push(data);
      const rem = data.length % 512;
      if (rem !== 0) blocks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return gzipSync(Buffer.concat(blocks));
}

function makeManifest(overrides: Partial<PrPreviewManifest> = {}): PrPreviewManifest {
  return {
    schemaVersion: 1,
    repo: 'MoonshotAI/kimi-code',
    headRepo: 'MoonshotAI/kimi-code',
    pr: 5970,
    commitSha: SHA_A,
    branch: 'feat/pr-preview',
    title: 'feat: preview desktop pull requests',
    builtAt: '2026-12-04T00:00:00.000Z',
    desktopVersion: '1.6.0',
    electronVersion: '45.1.0',
    electronMajor: 45,
    nodePtyVersion: '1.1.0',
    nativeSourceHash: BASE_COMPAT.nativeSourceHash,
    nativePlatforms: [],
    windowsBashLockHash: BASE_COMPAT.windowsBashLockHash,
    ...overrides,
  };
}

function buildValidBundleTarball(manifestOverrides: Partial<PrPreviewManifest> = {}, includeDarwinNative = false): Buffer {
  const manifest = makeManifest({
    ...(includeDarwinNative ? { nativePlatforms: ['darwin-arm64'], nativeSourceHash: 'changed-native-hash' } : {}),
    ...manifestOverrides,
  });
  const entries: TarTestEntry[] = [
    { path: 'package/manifest.json', content: JSON.stringify(manifest) },
    { path: 'package/out/main.cjs', content: 'module.exports = { booted: true };' },
    { path: 'package/out/preload.cjs', content: 'module.exports = {};' },
    { path: 'package/desktop-dist/index.html', content: '<!doctype html><html></html>' },
  ];
  if (includeDarwinNative) {
    entries.push({
      path: 'package/native/darwin-arm64/screenshot-window-list/screenshot-window-list',
      content: '#!/bin/sh\necho ok\n',
      mode: 0o755,
      usePax: true,
    });
  }
  return createTgzFromEntries(entries);
}

function writeBundleOnDisk(userDataDir: string, manifestOverrides: Partial<PrPreviewManifest> = {}): string {
  const manifest = makeManifest(manifestOverrides);
  const bundleDir = prPreviewBundleDir(userDataDir, manifest.commitSha);
  mkdirSync(join(bundleDir, 'out'), { recursive: true });
  mkdirSync(join(bundleDir, 'desktop-dist'), { recursive: true });
  writeFileSync(join(bundleDir, 'manifest.json'), JSON.stringify(manifest));
  writeFileSync(join(bundleDir, 'out', 'main.cjs'), 'globalThis.__TEST_BUNDLE_RAN__ = true;\n');
  writeFileSync(join(bundleDir, 'out', 'preload.cjs'), '');
  writeFileSync(join(bundleDir, 'desktop-dist', 'index.html'), '<html></html>');
  return bundleDir;
}

let tempRoot = '';

beforeEach(() => {
  tempRoot = mkdtempSync(join(tmpdir(), 'kimi-pr-preview-test-'));
  appMock.isPackaged = true;
  appMock.getVersion.mockReturnValue('1.6.0-canary.42');
  appMock.getPath.mockReturnValue(tempRoot);
  setPrPreviewRuntimeContext(undefined);
  delete (globalThis as Record<string, unknown>)['__TEST_BUNDLE_RAN__'];
});

afterEach(() => {
  setPrPreviewRuntimeContext(undefined);
  delete (globalThis as Record<string, unknown>)['__TEST_BUNDLE_RAN__'];
  if (tempRoot !== '') {
    rmSync(tempRoot, { recursive: true, force: true });
  }
});

describe('parsePrNumberInput', () => {
  it('parses plain PR numbers, prefixed numbers, and same-repo GitHub URLs', () => {
    expect(parsePrNumberInput('5970')).toBe(5970);
    expect(parsePrNumberInput(' #5970 ')).toBe(5970);
    expect(parsePrNumberInput('PR #42')).toBe(42);
    expect(parsePrNumberInput('https://github.com/MoonshotAI/kimi-code/pull/5970')).toBe(5970);
    expect(parsePrNumberInput('https://github.com/moonshotai/kimi-code/pull/5970/files#diff-1')).toBe(5970);
  });

  it('rejects foreign repositories and invalid values', () => {
    expect(parsePrNumberInput('')).toBeNull();
    expect(parsePrNumberInput('0')).toBeNull();
    expect(parsePrNumberInput('-5')).toBeNull();
    expect(parsePrNumberInput('https://github.com/other-org/kimi-code/pull/5970')).toBeNull();
    expect(parsePrNumberInput('https://example.com/MoonshotAI/kimi-code/pull/5970')).toBeNull();
  });
});

describe('extractNpmTarballToDirectory', () => {
  it('extracts ustar and PAX long-path entries while stripping package/ and preserving executable mode', async () => {
    const dest = join(tempRoot, 'extracted');
    const longRel = `assets/${'a'.repeat(110)}.js`;
    const tgz = createTgzFromEntries([
      { path: 'package/manifest.json', content: '{"ok":true}' },
      { path: `package/desktop-dist/${longRel}`, content: 'console.log(1);', usePax: true },
      { path: 'package/native/darwin-arm64/tool', content: '#!/bin/sh\n', mode: 0o755 },
    ]);

    await extractNpmTarballToDirectory(tgz, dest);
    expect(readFileSync(join(dest, 'manifest.json'), 'utf8')).toBe('{"ok":true}');
    expect(readFileSync(join(dest, 'desktop-dist', longRel), 'utf8')).toBe('console.log(1);');
    const executableBits =
      process.platform === 'win32' ? 0o111 : statSync(join(dest, 'native/darwin-arm64/tool')).mode & 0o111;
    expect(executableBits).not.toBe(0);
  });

  it('rejects path traversal, absolute paths, and symlinks', async () => {
    const dest = join(tempRoot, 'unsafe');
    const traversal = createTgzFromEntries([{ path: 'package/../../escape.txt', content: 'bad' }]);
    await expect(extractNpmTarballToDirectory(traversal, dest)).rejects.toThrow(/traversal/i);

    const absolute = createTgzFromEntries([{ path: '/etc/passwd', content: 'bad' }]);
    await expect(extractNpmTarballToDirectory(absolute, dest)).rejects.toThrow(/absolute/i);

    const symlink = createTgzFromEntries([{ path: 'package/link', typeFlag: '2' }]);
    await expect(extractNpmTarballToDirectory(symlink, dest)).rejects.toThrow(/unsupported tar entry type/i);
  });
});

describe('stagePrPreviewPackage and computeNativeSourceHash', () => {
  it('normalizes CRLF and ignores dist directories in nativeSourceHash', () => {
    const rootLf = join(tempRoot, 'root-lf');
    const rootCrlf = join(tempRoot, 'root-crlf');
    mkdirSync(join(rootLf, 'native', 'tool', 'dist'), { recursive: true });
    mkdirSync(join(rootCrlf, 'native', 'tool'), { recursive: true });
    writeFileSync(join(rootLf, 'native', 'tool', 'main.c'), 'int main() {\n  return 0;\n}\n');
    writeFileSync(join(rootLf, 'native', 'tool', 'dist', 'compiled.node'), 'binary-noise');
    writeFileSync(join(rootCrlf, 'native', 'tool', 'main.c'), 'int main() {\r\n  return 0;\r\n}\r\n');

    expect(computeNativeSourceHash(rootLf)).toBe(computeNativeSourceHash(rootCrlf));
  });

  it('stages preview bundle with native artifacts and rejects fork headRepo', async () => {
    const fakeDesktop = join(tempRoot, 'fake-desktop');
    mkdirSync(join(fakeDesktop, 'out'), { recursive: true });
    mkdirSync(join(fakeDesktop, 'desktop-dist'), { recursive: true });
    mkdirSync(join(fakeDesktop, 'native', 'clamshell-tool'), { recursive: true });
    mkdirSync(join(fakeDesktop, 'build'), { recursive: true });
    writeFileSync(
      join(fakeDesktop, 'package.json'),
      JSON.stringify({
        name: 'kimi-code-app',
        version: '1.6.0',
        dependencies: { 'node-pty': '1.1.0' },
        devDependencies: { electron: '45.1.0' },
      }),
    );
    writeFileSync(join(fakeDesktop, 'out', 'main.cjs'), 'module.exports = {};');
    writeFileSync(join(fakeDesktop, 'out', 'preload.cjs'), 'module.exports = {};');
    writeFileSync(join(fakeDesktop, 'desktop-dist', 'index.html'), '<html></html>');
    writeFileSync(join(fakeDesktop, 'native', 'clamshell-tool', 'main.c'), 'int x = 1;\n');
    writeFileSync(join(fakeDesktop, 'build', 'windows-bash-packages.lock.json'), '{}\n');

    const nativeArtifacts = join(tempRoot, 'native-artifacts');
    mkdirSync(join(nativeArtifacts, 'darwin-arm64', 'clamshell-tool'), { recursive: true });
    writeFileSync(join(nativeArtifacts, 'darwin-arm64', 'clamshell-tool', 'clamshell-tool'), '#!/bin/sh\n');

    const stagedOut = join(tempRoot, 'staged-pkg');
    const staged = await stagePrPreviewPackage({
      desktopRoot: fakeDesktop,
      outDir: stagedOut,
      nativeArtifactsDir: nativeArtifacts,
      pr: 5970,
      commitSha: SHA_A,
      branch: 'feat/pr-preview',
      title: 'feat: preview',
      headRepo: 'MoonshotAI/kimi-code',
    });

    expect(staged.manifest.nativePlatforms).toEqual(['darwin-arm64']);
    expect(staged.packageJson.files).toContain('native');

    await expect(
      stagePrPreviewPackage({
        desktopRoot: fakeDesktop,
        outDir: stagedOut,
        pr: 5970,
        commitSha: SHA_A,
        branch: 'feat/pr-preview',
        headRepo: 'attacker/kimi-code',
      }),
    ).rejects.toThrow(/non-first-party/i);
  });
});

describe('bootActivePrPreview', () => {
  it('hands off to bundle main, prevents recursive re-entry, and keeps NODE_PATH clean', () => {
    const bundleDir = writeBundleOnDisk(tempRoot);
    writePersistedPrPreviewState(tempRoot, {
      schemaVersion: 1,
      active: {
        pr: 5970,
        commitSha: SHA_A,
        shortSha: '90c8b74',
        branch: 'feat/pr-preview',
        builtAt: '2026-12-04T00:00:00Z',
        activatedAt: '2026-12-04T00:01:00Z',
        nativeIncluded: false,
        nativeFallback: false,
      },
      bootFailures: 0,
      lastRollback: null,
    });

    vi.stubEnv('NODE_PATH', undefined);

    let nestedBootCallResult: boolean | null = null;
    const booted = bootActivePrPreview({
      userDataDir: tempRoot,
      argv: ['electron'],
      env: process.env,
      hostVersion: '1.6.0-canary.42',
      isPackaged: true,
      hostAppPath: '/Applications/Kimi Code Canary.app/Contents/Resources/app.asar',
      hostResourcesPath: '/Applications/Kimi Code Canary.app/Contents/Resources',
      hostCompat: BASE_COMPAT,
      installHooks: () => undefined,
      loadBundleMain: (entryPath) => {
        expect(entryPath).toBe(join(bundleDir, 'out', 'main.cjs'));
        nestedBootCallResult = bootActivePrPreview({ userDataDir: tempRoot });
      },
    });

    expect(booted).toBe(true);
    expect(nestedBootCallResult).toBe(false);
    expect(process.env['NODE_PATH']).toBeUndefined();
    expect(getPrPreviewRuntimeContext()?.active.pr).toBe(5970);
    expect(resolvePrPreviewRendererDistRoot()).toBe(join(bundleDir, 'desktop-dist'));
    expect(readPersistedPrPreviewState(tempRoot).bootFailures).toBe(1);
  });

  it('auto-rolls back to host Canary when bootFailures reaches threshold', () => {
    writeBundleOnDisk(tempRoot);
    writePersistedPrPreviewState(tempRoot, {
      schemaVersion: 1,
      active: {
        pr: 5970,
        commitSha: SHA_A,
        shortSha: '90c8b74',
        branch: 'feat/pr-preview',
        title: 'broken pr',
        builtAt: '2026-12-04T00:00:00Z',
        activatedAt: '2026-12-04T00:01:00Z',
        nativeIncluded: false,
        nativeFallback: false,
      },
      bootFailures: 2,
      lastBootError: 'ReferenceError: boom',
      lastRollback: null,
    });

    const loadSpy = vi.fn();
    const booted = bootActivePrPreview({
      userDataDir: tempRoot,
      argv: ['electron'],
      env: {},
      hostVersion: '1.6.0-canary.42',
      isPackaged: true,
      hostCompat: BASE_COMPAT,
      installHooks: () => undefined,
      loadBundleMain: loadSpy,
    });

    expect(booted).toBe(false);
    expect(loadSpy).not.toHaveBeenCalled();
    const after = readPersistedPrPreviewState(tempRoot);
    expect(after.active).toBeNull();
    expect(after.bootFailures).toBe(0);
    expect(after.lastRollback).toMatchObject({
      pr: 5970,
      reason: 'crash-loop',
      detail: 'ReferenceError: boom',
    });
  });

  it('rolls back synchronously if bundle main throws during require and honors --no-pr-preview', () => {
    writeBundleOnDisk(tempRoot);
    writePersistedPrPreviewState(tempRoot, {
      schemaVersion: 1,
      active: {
        pr: 5970,
        commitSha: SHA_A,
        shortSha: '90c8b74',
        branch: 'feat/pr-preview',
        builtAt: '2026-12-04T00:00:00Z',
        activatedAt: '2026-12-04T00:01:00Z',
        nativeIncluded: false,
        nativeFallback: false,
      },
      bootFailures: 0,
      lastRollback: null,
    });

    const booted = bootActivePrPreview({
      userDataDir: tempRoot,
      argv: ['electron'],
      env: {},
      hostVersion: '1.6.0-canary.42',
      isPackaged: true,
      hostCompat: BASE_COMPAT,
      installHooks: () => undefined,
      loadBundleMain: () => {
        throw new Error('SyntaxError in bundle');
      },
    });

    expect(booted).toBe(false);
    expect(getPrPreviewRuntimeContext()).toBeNull();
    expect(readPersistedPrPreviewState(tempRoot).lastRollback).toMatchObject({
      pr: 5970,
      reason: 'boot-error',
      detail: 'SyntaxError in bundle',
    });

    writePersistedPrPreviewState(tempRoot, {
      schemaVersion: 1,
      active: {
        pr: 5970,
        commitSha: SHA_A,
        shortSha: '90c8b74',
        branch: 'feat/pr-preview',
        builtAt: '2026-12-04T00:00:00Z',
        activatedAt: '2026-12-04T00:01:00Z',
        nativeIncluded: false,
        nativeFallback: false,
      },
      bootFailures: 0,
      lastRollback: null,
    });

    expect(
      bootActivePrPreview({
        userDataDir: tempRoot,
        argv: ['electron', '--no-pr-preview'],
        env: {},
        hostVersion: '1.6.0-canary.42',
        isPackaged: true,
        hostCompat: BASE_COMPAT,
      }),
    ).toBe(false);
    expect(readPersistedPrPreviewState(tempRoot).lastRollback?.reason).toBe('disabled-by-flag');
  });
});

describe('startPrPreview, exitPrPreview, and cache GC', () => {
  it('blocks external fork pull requests at GitHub metadata check', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          number: 5970,
          title: 'fork pr',
          head: {
            sha: SHA_A,
            ref: 'patch-1',
            repo: { full_name: 'external-user/kimi-code' },
          },
        }),
        { status: 200 },
      ),
    );

    const res = await startPrPreview('5970', {
      fetchImpl: fetchMock,
      userDataDir: tempRoot,
      hostVersion: '1.6.0-canary.42',
      isPackaged: true,
      hostCompat: BASE_COMPAT,
    });

    expect(res).toMatchObject({
      status: 'error',
      code: 'fork-not-allowed',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('activates 3A native binaries when nativeSourceHash changed and platform artifact is bundled', async () => {
    const tgz = buildValidBundleTarball({ commitSha: SHA_A }, true);
    const relaunchSpy = vi.fn();

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = requestUrl(input);
      if (url.includes('api.github.com')) {
        return new Response(
          JSON.stringify({
            number: 5970,
            title: 'feat: native screenshot update',
            user: { login: 'alice' },
            head: {
              sha: SHA_A,
              ref: 'feat/native-shot',
              repo: { full_name: 'MoonshotAI/kimi-code' },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(new Uint8Array(tgz), {
        status: 200,
        headers: { 'content-length': String(tgz.length) },
      });
    });

    const phases: string[] = [];
    const res = await startPrPreview('#5970', {
      fetchImpl: fetchMock,
      userDataDir: tempRoot,
      hostVersion: '1.6.0-canary.42',
      isPackaged: true,
      hostCompat: BASE_COMPAT,
      platform: 'darwin',
      arch: 'arm64',
      onProgress: (p) => phases.push(p.phase),
      triggerRelaunch: relaunchSpy,
    });

    expect(res).toMatchObject({
      status: 'relaunching',
      info: {
        pr: 5970,
        shortSha: '90c8b74',
        branch: 'feat/native-shot',
        nativeIncluded: true,
        nativeFallback: false,
      },
    });
    expect(phases).toContain('resolving');
    expect(phases).toContain('downloading');
    expect(phases).toContain('extracting');
    expect(phases).toContain('ready');
    expect(relaunchSpy).toHaveBeenCalledOnce();

    const booted = bootActivePrPreview({
      userDataDir: tempRoot,
      argv: ['electron'],
      env: {},
      hostVersion: '1.6.0-canary.42',
      isPackaged: true,
      hostCompat: BASE_COMPAT,
      platform: 'darwin',
      arch: 'arm64',
      installHooks: () => undefined,
      loadBundleMain: () => undefined,
    });
    expect(booted).toBe(true);
    expect(resolvePrPreviewNativeResource('screenshot-window-list', 'screenshot-window-list')).toBe(
      join(prPreviewBundleDir(tempRoot, SHA_A), 'native/darwin-arm64/screenshot-window-list/screenshot-window-list'),
    );
  });

  it('falls back to pkg.pr.new @<pr> when GitHub API is rate-limited (403) and rejects ABI mismatch', async () => {
    const validTgz = buildValidBundleTarball({ pr: 5970, commitSha: SHA_B });
    const relaunchSpy = vi.fn();
    const fetchRateLimited = vi.fn<typeof fetch>(async (input) => {
      const url = requestUrl(input);
      if (url.includes('api.github.com')) {
        return new Response('rate limit exceeded', { status: 403 });
      }
      expect(url).toContain('@5970');
      return new Response(new Uint8Array(validTgz), { status: 200 });
    });

    const fallbackRes = await startPrPreview('5970', {
      fetchImpl: fetchRateLimited,
      userDataDir: tempRoot,
      hostVersion: '1.6.0-canary.42',
      isPackaged: true,
      hostCompat: BASE_COMPAT,
      triggerRelaunch: relaunchSpy,
    });
    expect(fallbackRes).toMatchObject({
      status: 'relaunching',
      info: { pr: 5970, commitSha: SHA_B },
    });

    const incompatibleTgz = buildValidBundleTarball({
      pr: 5971,
      commitSha: SHA_C,
      electronVersion: '46.0.0',
      electronMajor: 46,
    });
    const abiRes = await startPrPreview('5971', {
      fetchImpl: async (input) =>
        requestUrl(input).includes('api.github.com')
          ? new Response('rate limited', { status: 429 })
          : new Response(new Uint8Array(incompatibleTgz), { status: 200 }),
      userDataDir: tempRoot,
      hostVersion: '1.6.0-canary.42',
      isPackaged: true,
      hostCompat: BASE_COMPAT,
      triggerRelaunch: relaunchSpy,
    });
    expect(abiRes).toMatchObject({
      status: 'error',
      code: 'incompatible-abi',
    });
  });

  it('reuses cached bundle without downloading, respects busy-session cancel, prunes cache, and exits', async () => {
    writeBundleOnDisk(tempRoot, { pr: 5970, commitSha: SHA_A });
    writeBundleOnDisk(tempRoot, { pr: 5972, commitSha: SHA_D });

    const fetchOnlyGithub = vi.fn<typeof fetch>(async (input) => {
      const url = requestUrl(input);
      if (url.includes('pkg.pr.new')) {
        throw new Error('should not download when bundle is already cached');
      }
      return new Response(
        JSON.stringify({
          number: 5970,
          title: 'same-repo pr',
          head: { sha: SHA_A, ref: 'feat/a', repo: { full_name: 'MoonshotAI/kimi-code' } },
        }),
        { status: 200 },
      );
    });

    const cancelledRes = await startPrPreview('5970', {
      fetchImpl: fetchOnlyGithub,
      userDataDir: tempRoot,
      hostVersion: '1.6.0-canary.42',
      isPackaged: true,
      hostCompat: BASE_COMPAT,
      shouldBlockRelaunch: async () => true,
    });
    expect(cancelledRes).toEqual({ status: 'cancelled' });
    expect(readPersistedPrPreviewState(tempRoot).active).toBeNull();

    const relaunchSpy = vi.fn();
    const okRes = await startPrPreview('5970', {
      fetchImpl: fetchOnlyGithub,
      userDataDir: tempRoot,
      hostVersion: '1.6.0-canary.42',
      isPackaged: true,
      hostCompat: BASE_COMPAT,
      triggerRelaunch: relaunchSpy,
    });
    expect(okRes).toMatchObject({ status: 'relaunching' });

    const stateWhileActive = getPrPreviewState({
      userDataDir: tempRoot,
      hostVersion: '1.6.0-canary.42',
      isPackaged: true,
    });
    expect(stateWhileActive.active?.pr).toBe(5970);

    const pruneRes = pruneCachedBundlesSync(tempRoot, new Set([SHA_A]), 1);
    expect(pruneRes.removedCount).toBe(1);

    const exitRes = await exitPrPreview({
      userDataDir: tempRoot,
      hostVersion: '1.6.0-canary.42',
      isPackaged: true,
      triggerRelaunch: relaunchSpy,
    });
    expect(exitRes).toEqual({ status: 'relaunching' });
    expect(readPersistedPrPreviewState(tempRoot).active).toBeNull();
  });
});
