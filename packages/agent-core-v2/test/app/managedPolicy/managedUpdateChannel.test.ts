import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'pathe';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readManagedUpdateChannel } from '#/app/managedPolicy/managedUpdateChannel';
import { createPosixTrustChecker, type ManagedPathTrustChecker } from '#/app/managedPolicy/trustCheck';

const permissiveTrust: ManagedPathTrustChecker = { checkPaths: () => new Map() };

describe('readManagedUpdateChannel', () => {
  let rootDir: string;

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'kimi-managed-channel-'));
    chmodSync(rootDir, 0o755);
  });

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true });
  });

  function write(rel: string, content: string, mode = 0o644): string {
    const path = join(rootDir, rel);
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o755 });
    writeFileSync(path, content, { mode });
    chmodSync(path, mode);
    return path;
  }

  it('returns null when the managed root does not exist', () => {
    expect(readManagedUpdateChannel({ rootDir: join(rootDir, 'missing'), trust: permissiveTrust })).toEqual({
      channel: null,
      warnings: [],
    });
  });

  it('returns null when config.toml has no update_channel', () => {
    write('config.toml', 'telemetry = false\n');
    expect(readManagedUpdateChannel({ rootDir, trust: permissiveTrust })).toEqual({
      channel: null,
      warnings: [],
    });
  });

  it('reads enterprise from config.toml and strips a UTF-8 BOM', () => {
    write('config.toml', `${String.fromCharCode(0xfeff)}update_channel = "enterprise"\n`);
    expect(readManagedUpdateChannel({ rootDir, trust: permissiveTrust })).toEqual({
      channel: 'enterprise',
      warnings: [],
    });
  });

  it('merges config.d fragments in sorted order after config.toml', () => {
    write('config.toml', 'update_channel = "stable"\n');
    write('config.d/20-override.toml', 'update_channel = "enterprise"\n');
    write('config.d/10-first.toml', 'update_channel = "canary"\n');
    expect(readManagedUpdateChannel({ rootDir, trust: permissiveTrust })).toEqual({
      channel: 'enterprise',
      warnings: [],
    });
  });

  it('warns and ignores invalid update_channel values', () => {
    write('config.toml', 'update_channel = "nightly"\n');
    const result = readManagedUpdateChannel({ rootDir, trust: permissiveTrust });
    expect(result.channel).toBeNull();
    expect(result.warnings[0]).toMatch(/invalid update_channel/);
  });

  it('warns and skips malformed TOML without throwing', () => {
    write('config.toml', 'update_channel = "enterprise"\n');
    write('config.d/broken.toml', 'not = [valid\n');
    const result = readManagedUpdateChannel({ rootDir, trust: permissiveTrust });
    expect(result.channel).toBe('enterprise');
    expect(result.warnings[0]).toMatch(/Skipping invalid managed config/);
  });

  it('rejects world-writable files and symlinks under POSIX trust checks', () => {
    const uid = process.getuid?.();
    if (process.platform === 'win32' || uid === undefined || uid === 0) return;
    const trust = createPosixTrustChecker(uid);

    const writable = write('config.toml', 'update_channel = "enterprise"\n', 0o666);
    const untrustedMode = readManagedUpdateChannel({ rootDir, platform: 'linux', trust });
    expect(untrustedMode.channel).toBeNull();
    expect(untrustedMode.warnings[0]).toContain(`Skipping untrusted managed file ${writable}: mode 666 allows group/other write access`);

    chmodSync(writable, 0o644);
    const target = write('target.toml', 'update_channel = "enterprise"\n');
    rmSync(writable);
    symlinkSync(target, writable);
    const untrustedSymlink = readManagedUpdateChannel({ rootDir, platform: 'linux', trust });
    expect(untrustedSymlink.channel).toBeNull();
    expect(untrustedSymlink.warnings[0]).toContain('symbolic links are not trusted');
  });
});
