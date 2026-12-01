import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const configPath = require.resolve('../../../electron-builder.config.cjs');
const childProcess = require('node:child_process') as typeof import('node:child_process');

afterEach(() => {
  delete require.cache[configPath];
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function fakeBundle() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-native-modules-'));
  const appDir = path.join(root, 'Kimi Code.app');
  const modulePath = path.join(appDir, 'Contents', 'Resources', 'app.asar.unpacked', 'node_modules', 'node-pty', 'build', 'Release', 'pty.node');
  const executable = path.join(appDir, 'Contents', 'MacOS', 'Kimi Code');
  fs.mkdirSync(path.dirname(modulePath), { recursive: true });
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  fs.writeFileSync(modulePath, '');
  fs.writeFileSync(executable, '');
  return { root, appDir, modulePath, executable };
}

function codesignStub(teams: Record<string, string>) {
  return vi.spyOn(childProcess, 'spawnSync').mockImplementation(((_command: string, args: readonly string[]) => {
    const file = args[args.length - 1]!;
    if (args.includes('-dv')) {
      return { status: 0, stdout: '', stderr: `Executable=${file}\nTeamIdentifier=${teams[file] ?? 'not set'}\n` };
    }
    return { status: 0, stdout: '', stderr: '' };
  }) as unknown as typeof childProcess.spawnSync);
}

describe('macOS entitlements', () => {
  const plist = fs.readFileSync(new URL('../../../build/entitlements.mac.plist', import.meta.url), 'utf8');

  it('keeps the hardened runtime strict: no library-validation bypass and no DYLD environment variables', () => {
    expect(plist).not.toContain('com.apple.security.cs.disable-library-validation');
    expect(plist).not.toContain('com.apple.security.cs.allow-dyld-environment-variables');
    expect(plist).toContain('com.apple.security.cs.allow-jit');
    expect(plist).toContain('com.apple.security.cs.allow-unsigned-executable-memory');
  });
});

describe('native module signing', () => {
  it('signs every bundled .node with the app identity before the bundle is sealed', async () => {
    vi.stubEnv('KIMI_DESKTOP_CANARY', 'false');
    vi.stubEnv('KIMI_DESKTOP_PREVIEW', 'false');
    vi.stubEnv('APPLE_SIGNING_IDENTITY', 'Developer ID Application: Moonshot AI (TEAM123)');
    const execFileSync = vi.spyOn(childProcess, 'execFileSync').mockReturnValue(Buffer.from(''));
    const bundle = fakeBundle();
    const config = require(configPath);

    await config.afterPack({
      electronPlatformName: 'darwin',
      appOutDir: bundle.root,
      packager: { appInfo: { productFilename: 'Kimi Code', version: '1.2.3' } },
    });

    expect(execFileSync).toHaveBeenCalledTimes(1);
    const [command, args] = execFileSync.mock.calls[0] as unknown as [string, string[]];
    expect(command).toBe('codesign');
    expect(args).toEqual(['--force', '--sign', 'Developer ID Application: Moonshot AI (TEAM123)', '--options', 'runtime', bundle.modulePath]);
  });

  it('accepts a bundle whose native modules carry the app TeamIdentifier', async () => {
    vi.stubEnv('KIMI_DESKTOP_CANARY', 'false');
    vi.stubEnv('KIMI_DESKTOP_PREVIEW', 'false');
    vi.stubEnv('APPLE_SIGNING_IDENTITY', 'Developer ID Application: Moonshot AI (TEAM123)');
    const bundle = fakeBundle();
    codesignStub({ [bundle.executable]: 'TEAM123', [bundle.modulePath]: 'TEAM123' });
    const config = require(configPath);

    await expect(config.afterSign({
      electronPlatformName: 'darwin',
      appOutDir: bundle.root,
      packager: { appInfo: { productFilename: 'Kimi Code', version: '1.2.3' } },
    })).resolves.toBeUndefined();
  });

  it('fails the build when a native module is signed by another Team', async () => {
    vi.stubEnv('KIMI_DESKTOP_CANARY', 'false');
    vi.stubEnv('KIMI_DESKTOP_PREVIEW', 'false');
    vi.stubEnv('APPLE_SIGNING_IDENTITY', 'Developer ID Application: Moonshot AI (TEAM123)');
    const bundle = fakeBundle();
    codesignStub({ [bundle.executable]: 'TEAM123', [bundle.modulePath]: 'OTHER99' });
    const config = require(configPath);

    await expect(config.afterSign({
      electronPlatformName: 'darwin',
      appOutDir: bundle.root,
      packager: { appInfo: { productFilename: 'Kimi Code', version: '1.2.3' } },
    })).rejects.toThrow(/signed by team OTHER99, expected TEAM123/);
  });

  it('fails the build when a native module is left unsigned', async () => {
    vi.stubEnv('KIMI_DESKTOP_CANARY', 'false');
    vi.stubEnv('KIMI_DESKTOP_PREVIEW', 'false');
    vi.stubEnv('APPLE_SIGNING_IDENTITY', 'Developer ID Application: Moonshot AI (TEAM123)');
    const bundle = fakeBundle();
    codesignStub({ [bundle.executable]: 'TEAM123' });
    const config = require(configPath);

    await expect(config.afterSign({
      electronPlatformName: 'darwin',
      appOutDir: bundle.root,
      packager: { appInfo: { productFilename: 'Kimi Code', version: '1.2.3' } },
    })).rejects.toThrow(/signed by team none, expected TEAM123/);
  });
});
