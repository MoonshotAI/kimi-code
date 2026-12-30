import type { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { appMock, baseWindowMock, dialogMock, ipcMainMock, menuMock } = vi.hoisted(() => ({
  appMock: {
    isPackaged: true,
    getVersion: vi.fn(() => '1.6.0-canary.42'),
    getPath: vi.fn(() => '/tmp/unused'),
    getAppPath: vi.fn(() => '/app/asar'),
    getLocale: vi.fn(() => 'zh-CN'),
    whenReady: vi.fn(() => Promise.resolve()),
    relaunch: vi.fn(),
    exit: vi.fn(),
    quit: vi.fn(),
    setPath: vi.fn(),
    on: vi.fn(),
    requestSingleInstanceLock: vi.fn(() => true),
    dock: { setMenu: vi.fn() },
  },
  baseWindowMock: { getAllWindows: vi.fn((): unknown[] => []) },
  dialogMock: { showMessageBox: vi.fn() },
  ipcMainMock: { on: vi.fn() },
  menuMock: {
    setApplicationMenu: vi.fn(),
    buildFromTemplate: vi.fn((template: readonly unknown[] = []) => {
      const items = [...template];
      return {
        items,
        append(item: unknown) {
          items.push(item);
        },
      };
    }),
  },
}));

vi.mock('electron', () => ({
  app: appMock,
  BaseWindow: baseWindowMock,
  dialog: dialogMock,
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
import {
  asPrPreviewState,
  parsePrNumberInput,
  type HostCompatFingerprint,
  type PrPreviewActiveInfo,
  type PrPreviewManifest,
} from '../../../src/shared/pr-preview';
import { extractNpmTarballToDirectory } from '../../../src/main/release/pr-preview-tgz';
import {
  getPrPreviewRuntimeContext,
  resolvePrPreviewNativeResource,
  resolvePrPreviewRendererDistRoot,
  setPrPreviewRuntimeContext,
} from '../../../src/main/release/pr-preview-runtime';
import {
  extraPrPreviewUserDataDir,
  prPreviewBundleDir,
  prPreviewStatePath,
  pruneCachedBundlesSync,
  readPersistedPrPreviewState,
  writePersistedPrPreviewState,
} from '../../../src/main/release/pr-preview-state';
import { bootActivePrPreview, bootExtraPrPreviewWindow, logPrPreviewBootOutcome } from '../../../src/main/release/pr-preview-boot';
import {
  EXTRA_PR_PREVIEW_WINDOW_ENV,
  stopExtraPrPreviewProcesses,
} from '../../../src/main/release/pr-preview-extra-window';
import {
  checkPrPreviewUpdate,
  exitPrPreview,
  getPrPreviewState,
  openPrPreviewWindow,
  startPrPreview,
  startPrPreviewUpdateMonitor,
  stopPrPreviewUpdateMonitor,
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

const requestUrl = (input: RequestInfo | URL): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

interface TarTestEntry {
  path: string;
  content?: Buffer | string;
  mode?: number;
  typeFlag?: string;
  usePax?: boolean;
}

function buildTarHeader(name: string, size: number, mode: number, typeFlag: string): Buffer {
  const header = Buffer.alloc(512, 0);
  const octal = (offset: number, length: number, value: number): void => {
    header.write(value.toString(8).padStart(length - 1, '0'), offset, length - 1, 'ascii');
  };
  header.write(name.slice(0, 100), 0, 'utf8');
  octal(100, 8, mode);
  octal(108, 8, 0);
  octal(116, 8, 0);
  octal(124, 12, size);
  octal(136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = typeFlag.charCodeAt(0);
  header.write('ustar', 257, 'ascii');
  header.write('00', 263, 'ascii');
  let checksum = 0;
  for (let i = 0; i < 512; i += 1) checksum += header[i]!;
  header.write(checksum.toString(8).padStart(6, '0'), 148, 6, 'ascii');
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function createTgzFromEntries(entries: TarTestEntry[]): Buffer {
  const blocks: Buffer[] = [];
  const pushPadded = (buf: Buffer): void => {
    blocks.push(buf);
    const rem = buf.length % 512;
    if (rem !== 0) blocks.push(Buffer.alloc(512 - rem, 0));
  };
  for (const entry of entries) {
    const data = Buffer.from(entry.content ?? '');
    if (entry.usePax || Buffer.byteLength(entry.path, 'utf8') > 99) {
      const suffix = ` path=${entry.path}\n`;
      let len = Buffer.byteLength(suffix, 'utf8') + 2;
      while (Buffer.byteLength(`${len}${suffix}`, 'utf8') !== len) len = Buffer.byteLength(`${len}${suffix}`, 'utf8');
      const pax = Buffer.from(`${len}${suffix}`, 'utf8');
      blocks.push(buildTarHeader('PaxHeader/entry', pax.length, 0o644, 'x'));
      pushPadded(pax);
    }
    blocks.push(buildTarHeader(entry.path.slice(0, 99), data.length, entry.mode ?? 0o644, entry.typeFlag ?? '0'));
    if (data.length > 0) pushPadded(data);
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
  writeFileSync(join(bundleDir, 'out', 'main.cjs'), 'module.exports = {};\n');
  writeFileSync(join(bundleDir, 'out', 'preload.cjs'), '');
  writeFileSync(join(bundleDir, 'desktop-dist', 'index.html'), '<html></html>');
  return bundleDir;
}

function seedActiveState(userDataDir: string, bootFailures = 0, lastBootError?: string): PrPreviewActiveInfo {
  const active: PrPreviewActiveInfo = {
    pr: 5970,
    commitSha: SHA_A,
    shortSha: '90c8b74',
    branch: 'feat/pr-preview',
    builtAt: '2026-12-04T00:00:00Z',
    activatedAt: '2026-12-04T00:01:00Z',
    nativeIncluded: false,
    nativeFallback: false,
  };
  writePersistedPrPreviewState(userDataDir, {
    schemaVersion: 1,
    active,
    bootFailures,
    ...(lastBootError !== undefined ? { lastBootError } : {}),
    lastRollback: null,
  });
  return active;
}

let tempRoot = '';

beforeEach(() => {
  tempRoot = mkdtempSync(join(tmpdir(), 'kimi-pr-preview-test-'));
  appMock.isPackaged = true;
  appMock.getVersion.mockReturnValue('1.6.0-canary.42');
  appMock.getPath.mockReturnValue(tempRoot);
  appMock.setPath.mockReset();
  appMock.quit.mockReset();
  appMock.relaunch = vi.fn();
  appMock.on.mockReset();
  baseWindowMock.getAllWindows.mockReset();
  baseWindowMock.getAllWindows.mockReturnValue([]);
  dialogMock.showMessageBox.mockReset();
  dialogMock.showMessageBox.mockResolvedValue({ response: 1, checkboxChecked: false });
  setPrPreviewRuntimeContext(undefined);
});

afterEach(() => {
  stopPrPreviewUpdateMonitor();
  stopExtraPrPreviewProcesses();
  vi.unstubAllEnvs();
  setPrPreviewRuntimeContext(undefined);
  if (tempRoot !== '') rmSync(tempRoot, { recursive: true, force: true });
});

describe('parsePrNumberInput and extractNpmTarballToDirectory', () => {
  it.each([
    ['5970', 5970],
    [' #5970 ', 5970],
    ['PR #42', 42],
    ['https://github.com/MoonshotAI/kimi-code/pull/5970', 5970],
    ['https://github.com/moonshotai/kimi-code/pull/5970/files#diff-1', 5970],
    ['', null],
    ['0', null],
    ['-5', null],
    ['https://github.com/other-org/kimi-code/pull/5970', null],
    ['https://example.com/MoonshotAI/kimi-code/pull/5970', null],
  ] as const)('parses %s -> %s', (raw, expected) => {
    expect(parsePrNumberInput(raw)).toBe(expected);
  });

  it('extracts PAX long paths with executable mode and rejects traversal, absolute paths, and symlinks', async () => {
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
    expect(process.platform === 'win32' ? 0o111 : statSync(join(dest, 'native/darwin-arm64/tool')).mode & 0o111).not.toBe(0);

    const unsafe = join(tempRoot, 'unsafe');
    await expect(extractNpmTarballToDirectory(createTgzFromEntries([{ path: 'package/../../escape.txt', content: 'x' }]), unsafe)).rejects.toThrow(/traversal/i);
    await expect(extractNpmTarballToDirectory(createTgzFromEntries([{ path: '/etc/passwd', content: 'x' }]), unsafe)).rejects.toThrow(/absolute/i);
    await expect(extractNpmTarballToDirectory(createTgzFromEntries([{ path: 'package/link', typeFlag: '2' }]), unsafe)).rejects.toThrow(/unsupported tar entry type/i);
  });
});

describe('stagePrPreviewPackage and computeNativeSourceHash', () => {
  it('normalizes CRLF in nativeSourceHash, stages native artifacts, and rejects fork headRepo', async () => {
    const rootLf = join(tempRoot, 'root-lf');
    const rootCrlf = join(tempRoot, 'root-crlf');
    mkdirSync(join(rootLf, 'native', 'tool', 'dist'), { recursive: true });
    mkdirSync(join(rootCrlf, 'native', 'tool'), { recursive: true });
    writeFileSync(join(rootLf, 'native', 'tool', 'main.c'), 'int main() {\n  return 0;\n}\n');
    writeFileSync(join(rootLf, 'native', 'tool', 'dist', 'compiled.node'), 'noise');
    writeFileSync(join(rootCrlf, 'native', 'tool', 'main.c'), 'int main() {\r\n  return 0;\r\n}\r\n');
    expect(computeNativeSourceHash(rootLf)).toBe(computeNativeSourceHash(rootCrlf));

    const fakeDesktop = join(tempRoot, 'fake-desktop');
    for (const sub of ['out', 'desktop-dist', 'native/clamshell-tool', 'build']) {
      mkdirSync(join(fakeDesktop, sub), { recursive: true });
    }
    writeFileSync(
      join(fakeDesktop, 'package.json'),
      JSON.stringify({ name: 'kimi-code-app', version: '1.6.0', dependencies: { 'node-pty': '1.1.0' }, devDependencies: { electron: '45.1.0' } }),
    );
    writeFileSync(
      join(fakeDesktop, 'out/main.cjs'),
      'module.exports = { load: () => [require("node-pty"), import(`node:fs`), import("electron"), import("./chunk.cjs"), import(\'node:buffer\')] };',
    );
    writeFileSync(join(fakeDesktop, 'out/preload.cjs'), 'module.exports = {};');
    writeFileSync(join(fakeDesktop, 'desktop-dist/index.html'), '<html></html>');
    writeFileSync(join(fakeDesktop, 'native/clamshell-tool/main.c'), 'int x = 1;\n');
    writeFileSync(join(fakeDesktop, 'build/windows-bash-packages.lock.json'), '{}\n');

    const nativeArtifacts = join(tempRoot, 'native-artifacts');
    mkdirSync(join(nativeArtifacts, 'darwin-arm64/clamshell-tool'), { recursive: true });
    writeFileSync(join(nativeArtifacts, 'darwin-arm64/clamshell-tool/clamshell-tool'), '#!/bin/sh\n');

    const stagedOut = join(tempRoot, 'staged-pkg');
    const staged = await stagePrPreviewPackage({
      desktopRoot: fakeDesktop,
      outDir: stagedOut,
      nativeArtifactsDir: nativeArtifacts,
      pr: 5970,
      commitSha: SHA_A,
      branch: 'feat/pr-preview',
      headRepo: 'MoonshotAI/kimi-code',
    });
    expect(staged.manifest.nativePlatforms).toEqual(['darwin-arm64']);
    expect(staged.packageJson.files).toContain('native');

    await expect(
      stagePrPreviewPackage({ desktopRoot: fakeDesktop, outDir: stagedOut, pr: 5970, commitSha: SHA_A, branch: 'feat/pr-preview', headRepo: 'attacker/kimi-code' }),
    ).rejects.toThrow(/non-first-party/i);
  });

  it.each([
    ['a template literal', 'import(`node-pty`)', 'node-pty'],
    ['double quotes', 'import("node-pty")', 'node-pty'],
    ['single quotes', "import('node-pty')", 'node-pty'],
    ['a package subpath', 'import("electron-updater/out/main")', 'electron-updater/out/main'],
  ])('refuses to stage a bundle that loads a host-provided module with import() written with %s', async (_form, call, specifier) => {
    const fakeDesktop = join(tempRoot, 'fake-desktop');
    for (const sub of ['out', 'desktop-dist']) {
      mkdirSync(join(fakeDesktop, sub), { recursive: true });
    }
    writeFileSync(join(fakeDesktop, 'out/main.cjs'), 'module.exports = {};');
    writeFileSync(join(fakeDesktop, 'out/controller-chunk.cjs'), `async function loadSpawn(){ return (await ${call}).spawn; }`);
    writeFileSync(join(fakeDesktop, 'out/preload.cjs'), 'module.exports = {};');
    writeFileSync(join(fakeDesktop, 'desktop-dist/index.html'), '<html></html>');

    const stagedOut = join(tempRoot, 'staged-pkg');
    await expect(
      stagePrPreviewPackage({ desktopRoot: fakeDesktop, outDir: stagedOut, pr: 5970, commitSha: SHA_A, branch: 'feat/pr-preview' }),
    ).rejects.toThrow(`controller-chunk.cjs: ${specifier}`);
    expect(existsSync(stagedOut)).toBe(false);
  });
});

describe('bootActivePrPreview', () => {
  it('hands off to bundle main, prevents recursive re-entry, and keeps NODE_PATH clean', () => {
    const bundleDir = writeBundleOnDisk(tempRoot);
    seedActiveState(tempRoot);
    vi.stubEnv('NODE_PATH', undefined);

    let nestedResult: boolean | null = null;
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
        nestedResult = bootActivePrPreview({ userDataDir: tempRoot });
      },
    });

    expect(booted).toBe(true);
    expect(nestedResult).toBe(false);
    expect(process.env['NODE_PATH']).toBeUndefined();
    expect(getPrPreviewRuntimeContext()?.active.pr).toBe(5970);
    expect(resolvePrPreviewRendererDistRoot()).toBe(join(bundleDir, 'desktop-dist'));
    expect(readPersistedPrPreviewState(tempRoot).bootFailures).toBe(1);

    const logger = { info: vi.fn(), warn: vi.fn() };
    logPrPreviewBootOutcome(logger);
    expect(logger.info).toHaveBeenCalledExactlyOnceWith('[pr-preview] running PR #5970 (90c8b74) on host 1.6.0-canary.42');
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('keeps the host Exit PR Preview entry when a preview bundle replaces the macOS Dock menu', async () => {
    vi.resetModules();
    const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
    const makeMenu = (items: { options: Record<string, unknown> }[] = []) => ({
      items,
      append(item: { options: Record<string, unknown> }) {
        items.push(item);
      },
    });
    const setDockMenu = vi.fn();
    const dock = { setMenu: setDockMenu };
    vi.doMock('electron', () => ({
      app: { ...appMock, dock },
      ipcMain: ipcMainMock,
      Menu: { ...menuMock, buildFromTemplate: vi.fn(() => makeMenu()) },
      MenuItem: class {
        constructor(public options: Record<string, unknown>) {}
      },
    }));
    try {
      const { bootActivePrPreview: boot } = await import('../../../src/main/release/pr-preview-boot');
      writeBundleOnDisk(tempRoot);
      seedActiveState(tempRoot);
      expect(
        boot({
          userDataDir: tempRoot,
          argv: ['electron'],
          env: {},
          hostVersion: '1.6.0-canary.42',
          isPackaged: true,
          hostCompat: BASE_COMPAT,
          loadBundleMain: () => undefined,
        }),
      ).toBe(true);
      await Promise.resolve();

      const previewMenu = makeMenu([{ options: { label: 'New Session' } }]);
      dock.setMenu(previewMenu as never);
      expect(previewMenu.items.map((i) => i.options['label'] ?? i.options['type']).slice(0, 2)).toEqual([
        'New Session',
        'separator',
      ]);
      expect(previewMenu.items.at(-1)?.options['label']).toContain('退出 PR 预览并重启');
    } finally {
      vi.doUnmock('electron');
      Object.defineProperty(process, 'platform', platformDescriptor);
    }
  });

  it('routes the host Exit PR Preview menu item through the active bundle relaunch guard', async () => {
    vi.resetModules();
    const makeMenu = (items: { options: Record<string, unknown> }[] = []) => {
      const menu = {
        items,
        append(item: { options: Record<string, unknown> }) {
          items.push(item);
        },
      };
      return { menu, submenu: menu };
    };
    const setApplicationMenu = vi.fn();
    const relaunch = vi.fn();
    const exit = vi.fn();
    vi.doMock('electron', () => ({
      app: { ...appMock, relaunch, exit },
      BaseWindow: baseWindowMock,
      dialog: dialogMock,
      ipcMain: ipcMainMock,
      Menu: { ...menuMock, setApplicationMenu },
      MenuItem: class {
        constructor(public options: Record<string, unknown>) {}
      },
    }));
    try {
      const { Menu } = await import('electron');
      const { bootActivePrPreview: boot } = await import('../../../src/main/release/pr-preview-boot');
      const { getPrPreviewRuntimeContext: getRuntime } = await import('../../../src/main/release/pr-preview-runtime');
      writeBundleOnDisk(tempRoot);
      seedActiveState(tempRoot);
      expect(
        boot({
          userDataDir: tempRoot,
          argv: ['electron'],
          env: {},
          hostVersion: '1.6.0-canary.42',
          isPackaged: true,
          hostCompat: BASE_COMPAT,
          loadBundleMain: () => undefined,
        }),
      ).toBe(true);

      const requestExit = vi.fn(async () => ({ status: 'cancelled' }));
      getRuntime()!.requestExit = requestExit;
      const top = makeMenu();
      Menu.setApplicationMenu({ items: [top] } as never);
      const exitItem = top.menu.items.find((item) => item.options['id'] === 'host-exit-pr-preview');
      expect(exitItem).toBeDefined();
      (exitItem!.options['click'] as () => void)();

      expect(requestExit).toHaveBeenCalledOnce();
      expect(readPersistedPrPreviewState(tempRoot).active?.pr).toBe(5970);
      expect(relaunch).not.toHaveBeenCalled();
      expect(exit).not.toHaveBeenCalled();

      const handledExit = vi.fn(async () => ({ status: 'relaunching' }));
      getRuntime()!.requestExit = handledExit;
      (exitItem!.options['click'] as () => void)();
      await vi.waitFor(() => expect(handledExit).toHaveBeenCalledOnce());
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
      expect(dialogMock.showMessageBox).not.toHaveBeenCalled();
      expect(readPersistedPrPreviewState(tempRoot).active?.pr).toBe(5970);
      expect(relaunch).not.toHaveBeenCalled();
      expect(exit).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock('electron');
    }
  });

  it('confirms with a native dialog before fallback exit when a preview bundle reports exit unavailable', async () => {
    vi.resetModules();
    const makeMenu = (items: { options: Record<string, unknown> }[] = []) => {
      const menu = {
        items,
        append(item: { options: Record<string, unknown> }) {
          items.push(item);
        },
      };
      return { menu, submenu: menu };
    };
    const setApplicationMenu = vi.fn();
    const relaunch = vi.fn();
    const exit = vi.fn();
    vi.doMock('electron', () => ({
      app: { ...appMock, relaunch, exit },
      BaseWindow: baseWindowMock,
      dialog: dialogMock,
      ipcMain: ipcMainMock,
      Menu: { ...menuMock, setApplicationMenu },
      MenuItem: class {
        constructor(public options: Record<string, unknown>) {}
      },
    }));
    try {
      const { Menu } = await import('electron');
      const { bootActivePrPreview: boot } = await import('../../../src/main/release/pr-preview-boot');
      const { getPrPreviewRuntimeContext: getRuntime } = await import('../../../src/main/release/pr-preview-runtime');
      writeBundleOnDisk(tempRoot);
      seedActiveState(tempRoot);
      expect(
        boot({
          userDataDir: tempRoot,
          argv: ['electron'],
          env: {},
          hostVersion: '1.9.0-preview.123.1.g12345678',
          isPackaged: true,
          hostCompat: BASE_COMPAT,
          loadBundleMain: () => undefined,
        }),
      ).toBe(true);

      const requestExit = vi.fn(async () => ({ status: 'unavailable' }));
      getRuntime()!.requestExit = requestExit;
      const top = makeMenu();
      Menu.setApplicationMenu({ items: [top] } as never);
      const exitItem = top.menu.items.find((item) => item.options['id'] === 'host-exit-pr-preview');
      (exitItem!.options['click'] as () => void)();
      expect(requestExit).toHaveBeenCalledOnce();

      await vi.waitFor(() => expect(readPersistedPrPreviewState(tempRoot).active).toBeNull());
      expect(dialogMock.showMessageBox).toHaveBeenCalledOnce();
      expect(dialogMock.showMessageBox).toHaveBeenCalledWith(
        expect.objectContaining({ cancelId: 0, buttons: ['取消', '退出并重启'] }),
      );
      expect(relaunch).toHaveBeenCalledOnce();
      expect(exit).toHaveBeenCalledOnce();

      seedActiveState(tempRoot);
      relaunch.mockClear();
      exit.mockClear();
      dialogMock.showMessageBox.mockClear();
      dialogMock.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false });
      requestExit.mockClear();
      (exitItem!.options['click'] as () => void)();
      expect(requestExit).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(dialogMock.showMessageBox).toHaveBeenCalledOnce());
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
      expect(readPersistedPrPreviewState(tempRoot).active?.pr).toBe(5970);
      expect(relaunch).not.toHaveBeenCalled();
      expect(exit).not.toHaveBeenCalled();

      getRuntime()!.requestExit = undefined;
      dialogMock.showMessageBox.mockClear();
      dialogMock.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false });
      (exitItem!.options['click'] as () => void)();
      await vi.waitFor(() => expect(dialogMock.showMessageBox).toHaveBeenCalledOnce());
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
      expect(readPersistedPrPreviewState(tempRoot).active?.pr).toBe(5970);
      expect(relaunch).not.toHaveBeenCalled();
      expect(exit).not.toHaveBeenCalled();

      dialogMock.showMessageBox.mockClear();
      dialogMock.showMessageBox.mockResolvedValueOnce({ response: 0, checkboxChecked: false });
      const cancelledExit = vi.fn(async () => ({ status: 'cancelled' }));
      getRuntime()!.requestExit = cancelledExit;
      (exitItem!.options['click'] as () => void)();
      await vi.waitFor(() => expect(cancelledExit).toHaveBeenCalledOnce());
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
      expect(dialogMock.showMessageBox).not.toHaveBeenCalled();
      expect(readPersistedPrPreviewState(tempRoot).active?.pr).toBe(5970);
      expect(relaunch).not.toHaveBeenCalled();
      expect(exit).not.toHaveBeenCalled();
    } finally {
      vi.doUnmock('electron');
    }
  });

  it('leaves the boot counter and the active preview alone when another instance holds the single-instance lock', () => {
    writeBundleOnDisk(tempRoot);
    const active = seedActiveState(tempRoot, 1);
    const loadSpy = vi.fn();
    const deps = {
      userDataDir: tempRoot,
      argv: ['electron'],
      env: {},
      hostVersion: '1.6.0-canary.42',
      isPackaged: true,
      hostCompat: BASE_COMPAT,
      installHooks: () => undefined,
      loadBundleMain: loadSpy,
    };

    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(bootActivePrPreview({ ...deps, acquireSingleInstanceLock: () => false })).toBe(false);
    }
    expect(loadSpy).not.toHaveBeenCalled();
    expect(readPersistedPrPreviewState(tempRoot)).toMatchObject({ active, bootFailures: 1, lastRollback: null });
    const logger = { info: vi.fn(), warn: vi.fn() };
    logPrPreviewBootOutcome(logger);
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();

    expect(bootActivePrPreview({ ...deps, acquireSingleInstanceLock: () => true })).toBe(true);
    expect(loadSpy).toHaveBeenCalledOnce();
    expect(readPersistedPrPreviewState(tempRoot).bootFailures).toBe(2);
  });

  it('boots a screenshot-diagnostics launch without taking the single-instance lock', () => {
    writeBundleOnDisk(tempRoot);
    seedActiveState(tempRoot);
    const acquireLock = vi.fn(() => false);
    expect(
      bootActivePrPreview({
        userDataDir: tempRoot,
        argv: ['electron', '--screenshot-diagnostics'],
        env: {},
        hostVersion: '1.6.0-canary.42',
        isPackaged: true,
        hostCompat: BASE_COMPAT,
        installHooks: () => undefined,
        loadBundleMain: () => undefined,
        acquireSingleInstanceLock: acquireLock,
      }),
    ).toBe(true);
    expect(acquireLock).not.toHaveBeenCalled();
  });

  it('rolls back on crash-loop threshold, synchronous boot-error, and --no-pr-preview', () => {
    const logger = { info: vi.fn(), warn: vi.fn() };
    writeBundleOnDisk(tempRoot);
    seedActiveState(tempRoot, 2, 'ReferenceError: boom');
    const loadSpy = vi.fn();
    expect(
      bootActivePrPreview({
        userDataDir: tempRoot,
        argv: ['electron'],
        env: {},
        hostVersion: '1.6.0-canary.42',
        isPackaged: true,
        hostCompat: BASE_COMPAT,
        installHooks: () => undefined,
        loadBundleMain: loadSpy,
      }),
    ).toBe(false);
    expect(loadSpy).not.toHaveBeenCalled();
    expect(readPersistedPrPreviewState(tempRoot).lastRollback).toMatchObject({ reason: 'crash-loop', detail: 'ReferenceError: boom' });
    logPrPreviewBootOutcome(logger);
    expect(logger.warn).toHaveBeenLastCalledWith(
      '[pr-preview] rolled back PR #5970 (90c8b74) to the host build reason=crash-loop boot_failures=2 detail="ReferenceError: boom"',
    );

    seedActiveState(tempRoot);
    expect(
      bootActivePrPreview({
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
      }),
    ).toBe(false);
    expect(readPersistedPrPreviewState(tempRoot).lastRollback).toMatchObject({ reason: 'boot-error', detail: 'SyntaxError in bundle' });
    logPrPreviewBootOutcome(logger);
    expect(logger.warn).toHaveBeenLastCalledWith(
      '[pr-preview] rolled back PR #5970 (90c8b74) to the host build reason=boot-error boot_failures=1 detail="SyntaxError in bundle"',
    );

    seedActiveState(tempRoot);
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
    logPrPreviewBootOutcome(logger);
    expect(logger.info).toHaveBeenCalledExactlyOnceWith(
      '[pr-preview] rolled back PR #5970 (90c8b74) to the host build reason=disabled-by-flag boot_failures=0',
    );
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });
});

describe('PR preview channel availability', () => {
  it('lets packaged Preview builds start and boot a PR preview while keeping packaged stable disabled', async () => {
    appMock.getVersion.mockReturnValue('1.9.0-preview.123.1.g12345678');
    expect(getPrPreviewState({ userDataDir: tempRoot }).available).toBe(true);

    const tgz = buildValidBundleTarball({ commitSha: SHA_A });
    const relaunchSpy = vi.fn();
    const deps = {
      userDataDir: tempRoot,
      hostCompat: BASE_COMPAT,
      platform: 'linux' as const,
      arch: 'x64',
      triggerRelaunch: relaunchSpy,
      fetchImpl: async (input: RequestInfo | URL) =>
        requestUrl(input).includes('api.github.com')
          ? new Response(JSON.stringify({ number: 5970, head: { sha: SHA_A, ref: 'feat/pr-preview', repo: { full_name: 'MoonshotAI/kimi-code' } } }), { status: 200 })
          : new Response(new Uint8Array(tgz), { status: 200 }),
    };
    expect(await startPrPreview('5970', deps)).toMatchObject({ status: 'relaunching', info: { pr: 5970 } });
    expect(relaunchSpy).toHaveBeenCalledOnce();

    const loadBundleMain = vi.fn();
    expect(
      bootActivePrPreview({
        userDataDir: tempRoot,
        argv: ['electron'],
        env: {},
        hostVersion: '1.9.0-preview.123.1.g12345678',
        isPackaged: true,
        hostCompat: BASE_COMPAT,
        platform: 'linux',
        arch: 'x64',
        installHooks: () => undefined,
        loadBundleMain,
      }),
    ).toBe(true);
    expect(loadBundleMain).toHaveBeenCalledOnce();
    expect(getPrPreviewRuntimeContext()?.active.pr).toBe(5970);
    setPrPreviewRuntimeContext(undefined);

    appMock.getVersion.mockReturnValue('1.9.0');
    const stableFetch = vi.fn(deps.fetchImpl);
    expect(getPrPreviewState({ userDataDir: tempRoot }).available).toBe(false);
    expect(await startPrPreview('5970', { ...deps, fetchImpl: stableFetch })).toEqual({ status: 'unavailable' });
    expect(stableFetch).not.toHaveBeenCalled();
    expect(bootActivePrPreview({ userDataDir: tempRoot, hostVersion: '1.9.0', isPackaged: true })).toBe(false);
  });
});

describe('startPrPreview, exitPrPreview, and cache GC', () => {
  const baseDeps = () => ({
    userDataDir: tempRoot,
    hostVersion: '1.6.0-canary.42',
    isPackaged: true,
    hostCompat: BASE_COMPAT,
  });

  it('blocks external forks, activates 3A native binaries, handles rate-limit fallback, and rejects ABI mismatch', async () => {
    const forkRes = await startPrPreview('5970', {
      ...baseDeps(),
      fetchImpl: async () =>
        new Response(JSON.stringify({ number: 5970, head: { sha: SHA_A, ref: 'p', repo: { full_name: 'external-user/kimi-code' } } }), { status: 200 }),
    });
    expect(forkRes).toMatchObject({ status: 'error', code: 'fork-not-allowed' });

    const nativeTgz = buildValidBundleTarball({ commitSha: SHA_A }, true);
    const relaunchSpy = vi.fn();
    const phases: string[] = [];
    const nativeRes = await startPrPreview('#5970', {
      ...baseDeps(),
      platform: 'darwin',
      arch: 'arm64',
      onProgress: (p) => phases.push(p.phase),
      triggerRelaunch: relaunchSpy,
      fetchImpl: async (input) =>
        requestUrl(input).includes('api.github.com')
          ? new Response(JSON.stringify({ number: 5970, head: { sha: SHA_A, ref: 'feat/native-shot', repo: { full_name: 'MoonshotAI/kimi-code' } } }), { status: 200 })
          : new Response(new Uint8Array(nativeTgz), { status: 200 }),
    });
    expect(nativeRes).toMatchObject({ status: 'relaunching', info: { pr: 5970, nativeIncluded: true, nativeFallback: false } });
    expect(phases).toEqual(expect.arrayContaining(['resolving', 'downloading', 'extracting', 'ready']));
    expect(relaunchSpy).toHaveBeenCalledOnce();

    expect(
      bootActivePrPreview({
        ...baseDeps(),
        argv: ['electron'],
        env: {},
        platform: 'darwin',
        arch: 'arm64',
        installHooks: () => undefined,
        loadBundleMain: () => undefined,
      }),
    ).toBe(true);
    expect(resolvePrPreviewNativeResource('screenshot-window-list', 'screenshot-window-list')).toBe(
      join(prPreviewBundleDir(tempRoot, SHA_A), 'native/darwin-arm64/screenshot-window-list/screenshot-window-list'),
    );
    setPrPreviewRuntimeContext(undefined);

    const rateLimitTgz = buildValidBundleTarball({ pr: 5970, commitSha: SHA_B });
    const fallbackRes = await startPrPreview('5970', {
      ...baseDeps(),
      triggerRelaunch: relaunchSpy,
      fetchImpl: async (input) =>
        requestUrl(input).includes('api.github.com')
          ? new Response('rate limit', { status: 403 })
          : new Response(new Uint8Array(rateLimitTgz), { status: 200 }),
    });
    expect(fallbackRes).toMatchObject({ status: 'relaunching', info: { pr: 5970, commitSha: SHA_B } });

    const incompatibleTgz = buildValidBundleTarball({ pr: 5971, commitSha: SHA_C, electronVersion: '46.0.0', electronMajor: 46 });
    const abiRes = await startPrPreview('5971', {
      ...baseDeps(),
      triggerRelaunch: relaunchSpy,
      fetchImpl: async (input) =>
        requestUrl(input).includes('api.github.com')
          ? new Response('rate limit', { status: 429 })
          : new Response(new Uint8Array(incompatibleTgz), { status: 200 }),
    });
    expect(abiRes).toMatchObject({ status: 'error', code: 'incompatible-abi' });
  });

  it('reuses cached bundle without downloading, respects busy-session cancel, prunes cache, and exits', async () => {
    writeBundleOnDisk(tempRoot, { pr: 5970, commitSha: SHA_A });
    writeBundleOnDisk(tempRoot, { pr: 5972, commitSha: SHA_D });

    const fetchOnlyGithub: typeof fetch = async (input) => {
      if (requestUrl(input).includes('pkg.pr.new')) throw new Error('unexpected tarball download');
      return new Response(JSON.stringify({ number: 5970, head: { sha: SHA_A, ref: 'feat/a', repo: { full_name: 'MoonshotAI/kimi-code' } } }), { status: 200 });
    };

    expect(await startPrPreview('5970', { ...baseDeps(), fetchImpl: fetchOnlyGithub, shouldBlockRelaunch: async () => true })).toEqual({ status: 'cancelled' });
    expect(readPersistedPrPreviewState(tempRoot).active).toBeNull();

    const relaunchSpy = vi.fn();
    expect(await startPrPreview('5970', { ...baseDeps(), fetchImpl: fetchOnlyGithub, triggerRelaunch: relaunchSpy })).toMatchObject({ status: 'relaunching' });
    expect(getPrPreviewState(baseDeps()).active?.pr).toBe(5970);
    expect(pruneCachedBundlesSync(tempRoot, new Set([SHA_A]), 1).removedCount).toBe(1);
    expect(await exitPrPreview({ ...baseDeps(), triggerRelaunch: relaunchSpy })).toEqual({ status: 'relaunching' });
    expect(readPersistedPrPreviewState(tempRoot).active).toBeNull();
  });

  it('falls back to the previous published or cached PR preview bundle when the latest commit is not built yet', async () => {
    const olderPublishedTgz = buildValidBundleTarball({ pr: 5970, commitSha: SHA_A });
    const relaunchSpy = vi.fn();

    const fallbackToPublished = await startPrPreview('5970', {
      ...baseDeps(),
      triggerRelaunch: relaunchSpy,
      fetchImpl: async (input) => {
        const url = requestUrl(input);
        if (url.includes('api.github.com')) {
          return new Response(
            JSON.stringify({
              number: 5970,
              head: { sha: SHA_B, ref: 'feat/pr-preview', repo: { full_name: 'MoonshotAI/kimi-code' } },
            }),
            { status: 200 },
          );
        }
        if (url.endsWith(`@${SHA_B}`)) {
          return new Response('not ready', { status: 404 });
        }
        if (url.endsWith('@5970')) {
          return new Response(new Uint8Array(olderPublishedTgz), { status: 200 });
        }
        return new Response('unexpected', { status: 500 });
      },
    });

    expect(fallbackToPublished).toMatchObject({
      status: 'relaunching',
      info: { pr: 5970, commitSha: SHA_A, shortSha: SHA_A.slice(0, 7) },
    });
    expect(relaunchSpy).toHaveBeenCalledOnce();
    expect(getPrPreviewState(baseDeps()).update).toEqual({
      latestCommitSha: SHA_B,
      latestShortSha: SHA_B.slice(0, 7),
      phase: 'pending',
    });

    expect(
      bootActivePrPreview({
        ...baseDeps(),
        argv: ['electron'],
        env: {},
        installHooks: () => undefined,
        loadBundleMain: () => undefined,
      }),
    ).toBe(true);
    expect(getPrPreviewState(baseDeps()).update).toEqual({
      latestCommitSha: SHA_B,
      latestShortSha: SHA_B.slice(0, 7),
      phase: 'pending',
    });
    setPrPreviewRuntimeContext(undefined);

    const reusedCachedWhenCursor = await startPrPreview('5970', {
      ...baseDeps(),
      triggerRelaunch: relaunchSpy,
      fetchImpl: async (input, init) => {
        const url = requestUrl(input);
        if (url.includes('api.github.com')) {
          return new Response(
            JSON.stringify({
              number: 5970,
              head: { sha: SHA_C, ref: 'feat/pr-preview', repo: { full_name: 'MoonshotAI/kimi-code' } },
            }),
            { status: 200 },
          );
        }
        if (url.endsWith(`@${SHA_C}`)) return new Response('not ready', { status: 404 });
        if (url.endsWith('@5970') && init?.method === 'HEAD') {
          return new Response(null, { status: 200, headers: { 'x-commit-key': `MoonshotAI:kimi-code:${SHA_A}` } });
        }
        throw new Error(`unexpected tarball download: ${url}`);
      },
    });
    expect(reusedCachedWhenCursor).toMatchObject({ status: 'relaunching', info: { pr: 5970, commitSha: SHA_A } });
    expect(getPrPreviewState(baseDeps()).update).toMatchObject({ latestCommitSha: SHA_C, phase: 'pending' });

    const brandNewPrRes = await startPrPreview('6001', {
      ...baseDeps(),
      triggerRelaunch: relaunchSpy,
      fetchImpl: async (input) =>
        requestUrl(input).includes('api.github.com')
          ? new Response(JSON.stringify({ number: 6001, head: { sha: SHA_D, ref: 'feat/new-pr', repo: { full_name: 'MoonshotAI/kimi-code' } } }), { status: 200 })
          : new Response('not ready', { status: 404 }),
    });
    expect(brandNewPrRes).toMatchObject({ status: 'error', code: 'artifact-not-ready', detail: SHA_D.slice(0, 7) });
  });

  it('tracks active PR updates from up-to-date -> pending (not latest) -> ready (update available)', async () => {
    vi.useFakeTimers();
    try {
      writeBundleOnDisk(tempRoot, { pr: 5970, commitSha: SHA_A });
      seedActiveState(tempRoot);

      let githubHeadSha = SHA_A;
      let githubEtag = '"etag-1"';
      let newBundlePublished = false;
      const emittedStates: string[] = [];

      const fetchImpl: typeof fetch = async (input, init) => {
        const url = requestUrl(input);
        if (url.includes('api.github.com')) {
          if (new Headers(init?.headers).get('if-none-match') === githubEtag) {
            return new Response(null, { status: 304, headers: { etag: githubEtag } });
          }
          return new Response(
            JSON.stringify({ number: 5970, head: { sha: githubHeadSha, ref: 'feat/pr-preview', repo: { full_name: 'MoonshotAI/kimi-code' } } }),
            { status: 200, headers: { etag: githubEtag } },
          );
        }
        if (url.endsWith(`@${SHA_B}`) && init?.method === 'HEAD') {
          return new Response(null, { status: newBundlePublished ? 200 : 404 });
        }
        return new Response('not found', { status: 404 });
      };

      const monitorDeps = {
        ...baseDeps(),
        fetchImpl,
        initialDelayMs: 100,
        pendingIntervalMs: 200,
        idleIntervalMs: 1000,
        onStateChanged: (s: { update?: { phase: string } | null }) => emittedStates.push(s.update?.phase ?? 'none'),
      };

      const stop = startPrPreviewUpdateMonitor(monitorDeps);
      await vi.advanceTimersByTimeAsync(100);
      expect(getPrPreviewState(baseDeps()).update).toBeNull();
      expect(emittedStates).toEqual([]);

      githubHeadSha = SHA_B;
      githubEtag = '"etag-2"';
      await vi.advanceTimersByTimeAsync(1000);
      expect(getPrPreviewState(baseDeps()).update).toMatchObject({ latestCommitSha: SHA_B, phase: 'pending' });
      expect(emittedStates).toEqual(['pending']);

      newBundlePublished = true;
      await vi.advanceTimersByTimeAsync(200);
      expect(getPrPreviewState(baseDeps()).update).toMatchObject({ latestCommitSha: SHA_B, phase: 'ready' });
      expect(emittedStates).toEqual(['pending', 'ready']);

      githubHeadSha = SHA_A;
      githubEtag = '"etag-3"';
      expect((await checkPrPreviewUpdate(monitorDeps)).update).toBeNull();
      expect(emittedStates).toEqual(['pending', 'ready', 'none']);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});


interface FakeChildProcess extends EventEmitter {
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  kill: ReturnType<typeof vi.fn>;
  unref: ReturnType<typeof vi.fn>;
}

function createFakeSpawn() {
  const calls: Array<{ command: string; args: readonly string[]; env?: NodeJS.ProcessEnv }> = [];
  const children: FakeChildProcess[] = [];
  const spawnImpl = ((command: string, args: readonly string[], options?: { env?: NodeJS.ProcessEnv }) => {
    const child: FakeChildProcess = Object.assign(new EventEmitter(), {
      exitCode: null,
      signalCode: null,
      kill: vi.fn(() => {
        child.exitCode = 0;
        child.emit('exit', 0);
        return true;
      }),
      unref: vi.fn(),
    });
    children.push(child);
    calls.push({ command, args, env: options?.env });
    return child;
  }) as unknown as typeof spawn;
  return { calls, children, spawnImpl };
}

function prBundleFetch(pr: number, sha: string, tgz: Buffer, tarballStatus = 200): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    if (requestUrl(input).includes('api.github.com')) {
      return new Response(JSON.stringify({ number: pr, head: { sha, ref: 'feat/preview', repo: { full_name: 'MoonshotAI/kimi-code' } } }), { status: 200 });
    }
    return new Response(new Uint8Array(tgz), { status: tarballStatus });
  }) as typeof fetch;
}

describe('openPrPreviewWindow and extra window boot/exit', () => {
  const deps = () => ({
    userDataDir: tempRoot,
    hostVersion: '1.6.0-canary.42',
    isPackaged: true,
    hostCompat: BASE_COMPAT,
  });

  it('opens a verified bundle in a separate process without touching host preview state or relaunch guards', async () => {
    const hostActive = {
      ...seedActiveState(tempRoot),
      pr: 42,
      commitSha: SHA_C,
      shortSha: SHA_C.slice(0, 7),
    };
    writePersistedPrPreviewState(tempRoot, {
      schemaVersion: 1,
      active: hostActive,
      bootFailures: 0,
      lastRollback: null,
    });
    const stateBefore = readFileSync(prPreviewStatePath(tempRoot), 'utf8');
    writeFileSync(
      join(tempRoot, 'ui-state.json'),
      JSON.stringify({
        onboarded: false,
        colorScheme: 'dark',
        pendingSessionContinue: { sessionIds: ['session-1'], armedAt: 1, fromVersion: '1.6.0' },
      }),
    );
    vi.stubEnv('KIMI_RENDERER_DEV_URL', 'http://127.0.0.1:5173');
    appMock.relaunch.mockClear();
    appMock.exit.mockClear();
    const tgz = buildValidBundleTarball({ pr: 5970, commitSha: SHA_A });
    const { calls, spawnImpl } = createFakeSpawn();
    const shouldBlockRelaunch = vi.fn(async () => true);
    const triggerRelaunch = vi.fn();
    const onStateChanged = vi.fn();

    const result = await openPrPreviewWindow('5970', {
      ...deps(),
      fetchImpl: prBundleFetch(5970, SHA_A, tgz),
      shouldBlockRelaunch,
      triggerRelaunch,
      onStateChanged,
      spawnImpl,
    });

    const bundleDir = prPreviewBundleDir(tempRoot, SHA_A);
    const extraUserDataDir = extraPrPreviewUserDataDir(tempRoot, 5970, SHA_A);
    expect(result).toMatchObject({ status: 'opened', info: { pr: 5970, commitSha: SHA_A } });
    expect(shouldBlockRelaunch).not.toHaveBeenCalled();
    expect(triggerRelaunch).not.toHaveBeenCalled();
    expect(onStateChanged).not.toHaveBeenCalled();
    expect(appMock.relaunch).not.toHaveBeenCalled();
    expect(appMock.exit).not.toHaveBeenCalled();
    expect(readFileSync(prPreviewStatePath(tempRoot), 'utf8')).toBe(stateBefore);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual([`--user-data-dir=${extraUserDataDir}`]);
    const payload = JSON.parse(calls[0]?.env?.[EXTRA_PR_PREVIEW_WINDOW_ENV] ?? '{}');
    expect(payload).toMatchObject({ bundleDir, userDataDir: extraUserDataDir, active: { pr: 5970, commitSha: SHA_A } });
    expect(calls[0]?.env?.['KIMI_RENDERER_DEV_URL']).toBeUndefined();

    const seeded = JSON.parse(readFileSync(join(extraUserDataDir, 'ui-state.json'), 'utf8'));
    expect(seeded).toMatchObject({ onboarded: true, colorScheme: 'dark' });
    expect('pendingSessionContinue' in seeded).toBe(false);
    expect(existsSync(join(extraUserDataDir, 'pr-preview'))).toBe(false);
    expect(payload.realMainPath).toBe(join(bundleDir, 'out', 'main.cjs'));
  });

  it('deduplicates a live commit, respawns after exit, and keeps live extra-window bundles out of cache pruning', async () => {
    const extraSha = SHA_B;
    writeBundleOnDisk(tempRoot, { pr: 5970, commitSha: extraSha });
    const { calls, children, spawnImpl } = createFakeSpawn();
    const cachedFetch: typeof fetch = async (input) => {
      if (requestUrl(input).includes('api.github.com')) {
        return new Response(JSON.stringify({ number: 5970, head: { sha: extraSha, ref: 'feat/preview', repo: { full_name: 'MoonshotAI/kimi-code' } } }), { status: 200 });
      }
      throw new Error('cached bundle should not download a tarball');
    };

    const first = await openPrPreviewWindow('5970', { ...deps(), isPackaged: false, fetchImpl: cachedFetch, spawnImpl });
    const second = await openPrPreviewWindow('5970', { ...deps(), isPackaged: false, fetchImpl: cachedFetch, spawnImpl });
    expect(first.status).toBe('opened');
    expect(second.status).toBe('opened');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual([`--user-data-dir=${extraPrPreviewUserDataDir(tempRoot, 5970, extraSha)}`, '/app/asar']);

    const runningChild = children[0]!;
    runningChild.exitCode = 0;
    runningChild.emit('exit', 0);
    await openPrPreviewWindow('5970', { ...deps(), isPackaged: false, fetchImpl: cachedFetch, spawnImpl });
    expect(calls).toHaveLength(2);

    const otherShas = ['3', '4', '5', '6', '7'].map((d) => d.repeat(40));
    for (const sha of otherShas) {
      writeBundleOnDisk(tempRoot, { pr: 7777, commitSha: sha });
    }
    const relaunchSpy = vi.fn();
    const startResult = await startPrPreview('7777', {
      ...deps(),
      fetchImpl: prBundleFetch(7777, otherShas[0]!, Buffer.alloc(0)),
      triggerRelaunch: relaunchSpy,
    });
    expect(startResult.status).toBe('relaunching');
    expect(relaunchSpy).toHaveBeenCalledOnce();
    expect(existsSync(prPreviewBundleDir(tempRoot, extraSha))).toBe(true);
    const remainingOthers = otherShas.filter((sha) => existsSync(prPreviewBundleDir(tempRoot, sha)));
    expect(remainingOthers.length).toBeLessThan(otherShas.length);
  });

  it('quits an extra-window process on exit without clearing persisted preview state or relaunching', async () => {
    const active = seedActiveState(tempRoot);
    const stateBefore = readFileSync(prPreviewStatePath(tempRoot), 'utf8');
    const bundleDir = writeBundleOnDisk(tempRoot, { pr: 5970, commitSha: SHA_A });
    setPrPreviewRuntimeContext({
      bootstrapped: true,
      hostVersion: '1.6.0-canary.42',
      hostAppPath: '/app',
      hostResourcesPath: '/resources',
      hostCompat: BASE_COMPAT,
      bundleDir,
      nativeDir: null,
      active,
      extraWindow: true,
    });
    const quitApp = vi.fn();
    const triggerRelaunch = vi.fn();
    const shouldBlockRelaunch = vi.fn(async () => true);

    expect(await exitPrPreview({ ...deps(), quitApp, triggerRelaunch, shouldBlockRelaunch })).toEqual({ status: 'relaunching' });
    expect(quitApp).toHaveBeenCalledOnce();
    expect(triggerRelaunch).not.toHaveBeenCalled();
    expect(shouldBlockRelaunch).not.toHaveBeenCalled();
    expect(readFileSync(prPreviewStatePath(tempRoot), 'utf8')).toBe(stateBefore);
  });

  it('titles extra windows and quits the extra process once when its main window closes', () => {
    const appListeners = new Map<string, (...args: unknown[]) => void>();
    appMock.on.mockImplementation((event: string, cb: (...args: unknown[]) => void) => {
      appListeners.set(event, cb);
      return appMock;
    });
    appMock.quit.mockClear();

    const closeHandlers: Array<(event: { preventDefault: () => void }) => void> = [];
    let closedHandler: (() => void) | undefined;
    const win = {
      isDestroyed: () => false,
      contentView: { children: [] as unknown[] },
      setTitle: vi.fn(),
      on: vi.fn((event: string, cb: (event: { preventDefault: () => void }) => void) => {
        if (event === 'close') closeHandlers.push(cb);
      }),
      once: vi.fn((event: string, cb: () => void) => {
        if (event === 'closed') closedHandler = cb;
      }),
    };
    const contentsHandlers = new Map<string, (event?: { preventDefault: () => void }) => void>();
    const contents = {
      getURL: () => 'app://renderer/index.html?kimi_desktop=1',
      on: (event: string, cb: (event?: { preventDefault: () => void }) => void) => {
        contentsHandlers.set(event, cb);
      },
    };
    win.contentView.children.push({ webContents: contents });
    baseWindowMock.getAllWindows.mockReturnValue([win]);

    const bundleDir = writeBundleOnDisk(tempRoot, { pr: 5970, commitSha: SHA_A });
    const active = seedActiveState(tempRoot);
    const env: NodeJS.ProcessEnv = {
      [EXTRA_PR_PREVIEW_WINDOW_ENV]: JSON.stringify({ bundleDir, userDataDir: join(tempRoot, 'extra'), active }),
    };
    bootExtraPrPreviewWindow({
      env,
      hostCompat: BASE_COMPAT,
      loadBundleMain: () => undefined,
    });

    appListeners.get('web-contents-created')?.({}, contents);
    const titleEvent = { preventDefault: vi.fn() };
    contentsHandlers.get('page-title-updated')?.(titleEvent);
    expect(titleEvent.preventDefault).toHaveBeenCalled();
    expect(win.setTitle).toHaveBeenCalledWith(`PR #${active.pr} (${active.shortSha}) 预览`);
    expect(closeHandlers).toHaveLength(1);

    const closeEvent = { preventDefault: vi.fn() };
    closeHandlers[0]?.(closeEvent);
    expect(closeEvent.preventDefault).toHaveBeenCalledOnce();
    expect(appMock.quit).toHaveBeenCalledOnce();

    const afterQuitClose = { preventDefault: vi.fn() };
    closeHandlers[0]?.(afterQuitClose);
    expect(afterQuitClose.preventDefault).not.toHaveBeenCalled();
    expect(appMock.quit).toHaveBeenCalledOnce();
    closedHandler?.();
    expect(appMock.quit).toHaveBeenCalledOnce();
  });

  it('boots bundle main directly into an isolated userData context and rejects recursion', () => {
    const bundleDir = writeBundleOnDisk(tempRoot, { pr: 5970, commitSha: SHA_A });
    const active = seedActiveState(tempRoot);
    const extraUserDataDir = join(tempRoot, 'extra-userdata');
    const env: NodeJS.ProcessEnv = {
      [EXTRA_PR_PREVIEW_WINDOW_ENV]: JSON.stringify({ bundleDir, userDataDir: extraUserDataDir, active }),
      KIMI_RENDERER_DEV_URL: 'http://127.0.0.1:5173',
    };
    const loaded: string[] = [];

    expect(bootExtraPrPreviewWindow({ env: {} })).toBe(false);
    expect(appMock.setPath).not.toHaveBeenCalled();

    const booted = bootExtraPrPreviewWindow({
      env,
      hostVersion: '1.6.0-canary.42',
      hostAppPath: '/app/asar',
      hostResourcesPath: '/resources',
      hostCompat: BASE_COMPAT,
      installHooks: () => undefined,
      loadBundleMain: (entryPath) => {
        loaded.push(entryPath);
        expect(getPrPreviewRuntimeContext()?.extraWindow).toBe(true);
        expect(getPrPreviewRuntimeContext()?.active.commitSha).toBe(SHA_A);
        expect(resolvePrPreviewRendererDistRoot()).toBe(join(bundleDir, 'desktop-dist'));
        expect(bootExtraPrPreviewWindow({ env, loadBundleMain: () => { throw new Error('recursive load'); } })).toBe(false);
        expect(bootActivePrPreview({ userDataDir: extraUserDataDir, env: {} })).toBe(false);
      },
    });

    expect(booted).toBe(true);
    expect(loaded).toEqual([join(bundleDir, 'out', 'main.cjs')]);
    expect(appMock.setPath).toHaveBeenCalledExactlyOnceWith('userData', extraUserDataDir);
    expect(env[EXTRA_PR_PREVIEW_WINDOW_ENV]).toBeUndefined();
    expect(env['KIMI_RENDERER_DEV_URL']).toBeUndefined();
    expect(existsSync(join(extraUserDataDir, 'pr-preview', 'state.json'))).toBe(false);
  });

  it('keeps extra-window state isolated from in-place start, update checks, and update monitor', async () => {
    const active: PrPreviewActiveInfo = {
      pr: 5970,
      commitSha: SHA_A,
      shortSha: '90c8b74',
      branch: 'feat/pr-preview',
      builtAt: '2026-12-04T00:00:00Z',
      activatedAt: '2026-12-04T00:01:00Z',
      nativeIncluded: false,
      nativeFallback: false,
    };
    const bundleDir = writeBundleOnDisk(tempRoot, { pr: 5970, commitSha: SHA_A });
    setPrPreviewRuntimeContext({
      bootstrapped: true,
      hostVersion: '1.6.0-canary.42',
      hostAppPath: '/app',
      hostResourcesPath: '/resources',
      hostCompat: BASE_COMPAT,
      bundleDir,
      nativeDir: null,
      active,
      extraWindow: true,
    });
    const fetchImpl = vi.fn(async () => {
      throw new Error('unexpected network request from extra window');
    }) as unknown as typeof fetch;
    const triggerRelaunch = vi.fn();
    const onStateChanged = vi.fn();

    const state = getPrPreviewState(deps());
    expect(state.extraWindow).toBe(true);
    expect(asPrPreviewState(state)?.extraWindow).toBe(true);

    expect(await startPrPreview('5970', { ...deps(), fetchImpl, triggerRelaunch })).toEqual({ status: 'unavailable' });
    expect(await checkPrPreviewUpdate({ ...deps(), fetchImpl, triggerRelaunch, onStateChanged })).toMatchObject({
      extraWindow: true,
      active: { pr: 5970 },
    });

    try {
      vi.useFakeTimers();
      startPrPreviewUpdateMonitor({ ...deps(), fetchImpl, initialDelayMs: 10, idleIntervalMs: 10 });
      await vi.advanceTimersByTimeAsync(60_000);
    } finally {
      vi.useRealTimers();
    }

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(triggerRelaunch).not.toHaveBeenCalled();
    expect(onStateChanged).not.toHaveBeenCalled();
    expect(existsSync(prPreviewStatePath(tempRoot))).toBe(false);

    setPrPreviewRuntimeContext(undefined);
    expect(getPrPreviewState(deps())).not.toHaveProperty('extraWindow');
  });

  it('disables native relaunch in extra-window boot so legacy relaunch calls only exit', () => {
    const bundleDir = writeBundleOnDisk(tempRoot, { pr: 5970, commitSha: SHA_A });
    const active: PrPreviewActiveInfo = {
      pr: 5970,
      commitSha: SHA_A,
      shortSha: '90c8b74',
      branch: 'feat/pr-preview',
      builtAt: '2026-12-04T00:00:00Z',
      activatedAt: '2026-12-04T00:01:00Z',
      nativeIncluded: false,
      nativeFallback: false,
    };
    const env: NodeJS.ProcessEnv = {
      [EXTRA_PR_PREVIEW_WINDOW_ENV]: JSON.stringify({ bundleDir, userDataDir: join(tempRoot, 'extra'), active }),
    };
    const nativeRelaunch = appMock.relaunch;
    appMock.exit.mockClear();

    const booted = bootExtraPrPreviewWindow({
      env,
      hostVersion: '1.6.0-canary.42',
      hostAppPath: '/app/asar',
      hostResourcesPath: '/resources',
      hostCompat: BASE_COMPAT,
      installHooks: () => undefined,
      loadBundleMain: () => {
        appMock.relaunch({ args: ['--legacy-relaunch'] });
        appMock.exit(0);
      },
    });

    expect(booted).toBe(true);
    expect(nativeRelaunch).not.toHaveBeenCalled();
    expect(appMock.exit).toHaveBeenCalledExactlyOnceWith(0);
  });
});
