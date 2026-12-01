import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { applyRuntimeEnvironmentOverrides, restoreRuntimeEnvironmentForRelaunch } from '../../../src/main/app/runtime-environment';

const { userDataDir } = vi.hoisted(() => ({ userDataDir: { value: '' } }));

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.0.0-canary.1',
    isPackaged: true,
    getPath: () => userDataDir.value,
  },
}));

const KEYS = ['KIMI_CODE_HOME', 'KIMI_CODE_OAUTH_HOST', 'KIMI_CODE_BASE_URL', 'KIMI_CODE_REMOTE_CONTROL_RELAY_URL'] as const;

let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'kimi-runtime-env-'));
  userDataDir.value = root;
  for (const key of KEYS) delete process.env[key];
});

afterEach(() => {
  restoreRuntimeEnvironmentForRelaunch();
  for (const key of KEYS) delete process.env[key];
  rmSync(root, { recursive: true, force: true });
});

describe('applyRuntimeEnvironmentOverrides', () => {
  it('applies a valid overrides file', () => {
    writeFileSync(join(root, 'runtime-environment.json'), JSON.stringify({ KIMI_CODE_BASE_URL: 'https://example.com' }));
    expect(applyRuntimeEnvironmentOverrides()).toBeNull();
    expect(process.env['KIMI_CODE_BASE_URL']).toBe('https://example.com');
  });

  it('still boots when the overrides file is unreadable', () => {
    writeFileSync(join(root, 'runtime-environment.json'), '{ not json');
    expect(() => applyRuntimeEnvironmentOverrides()).not.toThrow();
    expect(process.env['KIMI_CODE_BASE_URL']).toBeUndefined();
  });

  it('reports the unreadable overrides file instead of failing silently', () => {
    writeFileSync(join(root, 'runtime-environment.json'), '{ not json');
    expect(applyRuntimeEnvironmentOverrides()).toContain('ignoring unreadable runtime environment overrides');
  });

  it('still boots when an override names an endpoint that is not http(s)', () => {
    writeFileSync(join(root, 'runtime-environment.json'), JSON.stringify({ KIMI_CODE_BASE_URL: 'file:///etc/passwd' }));
    expect(applyRuntimeEnvironmentOverrides()).toContain('ignoring unreadable runtime environment overrides');
    expect(process.env['KIMI_CODE_BASE_URL']).toBeUndefined();
  });
});
