import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const appMocks = vi.hoisted(() => ({
  version: '1.40.0-canary.1',
  isPackaged: true,
  userDataDir: '',
}));

vi.mock('electron', () => ({
  app: {
    getVersion: () => appMocks.version,
    get isPackaged() {
      return appMocks.isPackaged;
    },
    getPath: (name: string) => (name === 'userData' ? appMocks.userDataDir : `/tmp/${name}`),
  },
}));

import {
  applyRuntimeEnvironmentOverrides,
  expandRuntimeHome,
  getRuntimeEnvironmentState,
  legacyRuntimeEnvironmentFilePath,
  parseRuntimeEnvironmentInput,
  readRuntimeEnvironment,
  restoreRuntimeEnvironmentForRelaunch,
  RuntimeEnvironmentValidationError,
  savedRuntimeEnvironmentFilePath,
  syncLegacyRuntimeEnvironmentForBoot,
  writeRuntimeEnvironment,
} from '../../../src/main/app/runtime-environment';
import { RUNTIME_ENVIRONMENT_KEYS } from '../../../src/shared/runtime-environment';

const ENV_SNAPSHOT_KEYS = [...RUNTIME_ENVIRONMENT_KEYS, 'KIMI_DESKTOP_ORIGINAL_ENV'] as const;

describe('runtime-environment persistence and process env management', () => {
  let tempDir: string;
  let fakeHome: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'kimi-runtime-env-'));
    fakeHome = join(tempDir, 'home-bob');
    appMocks.userDataDir = join(tempDir, 'userData');
    appMocks.version = '1.40.0-canary.1';
    appMocks.isPackaged = true;

    for (const key of ENV_SNAPSHOT_KEYS) {
      vi.stubEnv(key, undefined);
    }
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('parses flat JSON, portable home paths, and UTF-8 BOM + CRLF', () => {
    const parsed = parseRuntimeEnvironmentInput(
      true,
      '\uFEFF{\r\n  "KIMI_CODE_HOME": "$HOME/.kimi-code-test",\r\n  "KIMI_CODE_BASE_URL": "https://api.example.com/coding/v1"\r\n}\r\n',
    );
    expect(parsed).toEqual({
      enabled: true,
      overrides: {
        KIMI_CODE_HOME: '~/.kimi-code-test',
        KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1',
      },
    });

    const winHome = parseRuntimeEnvironmentInput(
      true,
      JSON.stringify({
        KIMI_CODE_HOME: '%USERPROFILE%\\.kimi-code-test',
        KIMI_CODE_OAUTH_HOST: 'https://auth.example.com',
      }),
    );
    expect(winHome).toEqual({
      enabled: true,
      overrides: {
        KIMI_CODE_HOME: '~/.kimi-code-test',
        KIMI_CODE_OAUTH_HOST: 'https://auth.example.com',
      },
    });

    expect(parseRuntimeEnvironmentInput(false, '')).toEqual({ enabled: false, overrides: {} });
    expect(parseRuntimeEnvironmentInput(false, '{}')).toEqual({ enabled: false, overrides: {} });
  });

  it('preserves portable ~/ paths in runtime-environment-saved.json while syncing expanded runtime-environment.json', () => {
    writeRuntimeEnvironment(
      {
        enabled: true,
        overrides: {
          KIMI_CODE_HOME: '~/.kimi-code-test',
          KIMI_CODE_OAUTH_HOST: 'https://auth.example.com',
          KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1',
          KIMI_CODE_REMOTE_CONTROL_RELAY_URL: 'https://relay.example.com',
        },
      },
      appMocks.userDataDir,
      fakeHome,
    );

    const persistedSaved = JSON.parse(readFileSync(savedRuntimeEnvironmentFilePath(appMocks.userDataDir), 'utf8'));
    expect(persistedSaved).toEqual({
      enabled: true,
      overrides: {
        KIMI_CODE_HOME: '~/.kimi-code-test',
        KIMI_CODE_OAUTH_HOST: 'https://auth.example.com',
        KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1',
        KIMI_CODE_REMOTE_CONTROL_RELAY_URL: 'https://relay.example.com',
      },
    });

    const syncedLegacy = JSON.parse(readFileSync(legacyRuntimeEnvironmentFilePath(appMocks.userDataDir), 'utf8'));
    expect(syncedLegacy).toEqual({
      KIMI_CODE_HOME: resolve(fakeHome, '.kimi-code-test'),
      KIMI_CODE_OAUTH_HOST: 'https://auth.example.com',
      KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1',
      KIMI_CODE_REMOTE_CONTROL_RELAY_URL: 'https://relay.example.com',
    });

    expect(expandRuntimeHome('~', fakeHome)).toBe(resolve(fakeHome));
  });

  it('migrates legacy runtime-environment.json automatically when runtime-environment-saved.json is absent', () => {
    const legacyPath = legacyRuntimeEnvironmentFilePath(appMocks.userDataDir);
    writeRuntimeEnvironment({ enabled: false, overrides: {} }, appMocks.userDataDir, fakeHome);
    rmSync(savedRuntimeEnvironmentFilePath(appMocks.userDataDir), { force: true });
    writeFileSync(
      legacyPath,
      JSON.stringify({
        KIMI_CODE_HOME: resolve(fakeHome, '.kimi-legacy'),
        KIMI_CODE_BASE_URL: 'https://legacy.example.com/coding/v1',
      }),
      'utf8',
    );

    expect(readRuntimeEnvironment(appMocks.userDataDir)).toEqual({
      enabled: true,
      overrides: {
        KIMI_CODE_HOME: resolve(fakeHome, '.kimi-legacy'),
        KIMI_CODE_BASE_URL: 'https://legacy.example.com/coding/v1',
      },
    });
  });

  it('applies, disables without losing overrides, and restores original process.env across relaunches', () => {
    vi.stubEnv('KIMI_CODE_OAUTH_HOST', 'https://shell-inherited.example.com');

    writeRuntimeEnvironment(
      {
        enabled: true,
        overrides: {
          KIMI_CODE_HOME: '~/.kimi-code-test',
          KIMI_CODE_OAUTH_HOST: 'https://auth-test.example.com',
          KIMI_CODE_BASE_URL: 'https://api-test.example.com/coding/v1',
        },
      },
      appMocks.userDataDir,
      fakeHome,
    );

    applyRuntimeEnvironmentOverrides(appMocks.userDataDir, fakeHome);
    expect(process.env['KIMI_CODE_HOME']).toBe(resolve(fakeHome, '.kimi-code-test'));
    expect(process.env['KIMI_CODE_OAUTH_HOST']).toBe('https://auth-test.example.com');
    expect(process.env['KIMI_CODE_BASE_URL']).toBe('https://api-test.example.com/coding/v1');

    const savedBeforeDisable = readRuntimeEnvironment(appMocks.userDataDir);
    writeRuntimeEnvironment(
      {
        enabled: false,
        overrides: savedBeforeDisable.overrides,
      },
      appMocks.userDataDir,
      fakeHome,
    );
    restoreRuntimeEnvironmentForRelaunch();
    applyRuntimeEnvironmentOverrides(appMocks.userDataDir, fakeHome);

    expect(process.env['KIMI_CODE_HOME']).toBeUndefined();
    expect(process.env['KIMI_CODE_OAUTH_HOST']).toBe('https://shell-inherited.example.com');
    expect(process.env['KIMI_CODE_BASE_URL']).toBeUndefined();
    expect(readRuntimeEnvironment(appMocks.userDataDir)).toEqual({
      enabled: false,
      overrides: {
        KIMI_CODE_HOME: '~/.kimi-code-test',
        KIMI_CODE_OAUTH_HOST: 'https://auth-test.example.com',
        KIMI_CODE_BASE_URL: 'https://api-test.example.com/coding/v1',
      },
    });
    expect(JSON.parse(readFileSync(legacyRuntimeEnvironmentFilePath(appMocks.userDataDir), 'utf8'))).toEqual({});
  });

  it('surfaces loadError and rawJson without crashing when runtime-environment-saved.json is malformed', () => {
    writeRuntimeEnvironment({ enabled: false, overrides: {} }, appMocks.userDataDir, fakeHome);
    const brokenRaw = '{\n  "KIMI_CODE_BASE_URL": trailing-comma\n}';
    writeFileSync(savedRuntimeEnvironmentFilePath(appMocks.userDataDir), brokenRaw, 'utf8');

    expect(() => applyRuntimeEnvironmentOverrides(appMocks.userDataDir, fakeHome)).not.toThrow();
    const state = getRuntimeEnvironmentState(appMocks.userDataDir);
    expect(state.available).toBe(true);
    expect(state.appliedEnabled).toBe(false);
    expect(state.loadError).toBeTruthy();
    expect(state.rawJson).toBe(brokenRaw);
  });

  it('syncs hand-edited runtime-environment-saved.json to runtime-environment.json before PR preview boot', () => {
    writeRuntimeEnvironment({ enabled: false, overrides: {} }, appMocks.userDataDir, fakeHome);
    writeFileSync(
      savedRuntimeEnvironmentFilePath(appMocks.userDataDir),
      JSON.stringify({
        enabled: true,
        overrides: {
          KIMI_CODE_HOME: '~/.kimi-hand',
          KIMI_CODE_BASE_URL: 'https://hand.example.com/coding/v1',
        },
      }),
      'utf8',
    );

    syncLegacyRuntimeEnvironmentForBoot(appMocks.userDataDir, fakeHome);
    const syncedLegacy = JSON.parse(readFileSync(legacyRuntimeEnvironmentFilePath(appMocks.userDataDir), 'utf8'));
    expect(syncedLegacy).toEqual({
      KIMI_CODE_HOME: resolve(fakeHome, '.kimi-hand'),
      KIMI_CODE_BASE_URL: 'https://hand.example.com/coding/v1',
    });
  });

  it('ignores overrides completely on packaged stable releases', () => {
    writeRuntimeEnvironment(
      {
        enabled: true,
        overrides: { KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1' },
      },
      appMocks.userDataDir,
      fakeHome,
    );
    appMocks.version = '1.40.0';
    appMocks.isPackaged = true;

    applyRuntimeEnvironmentOverrides(appMocks.userDataDir, fakeHome);
    expect(process.env['KIMI_CODE_BASE_URL']).toBeUndefined();
    expect(getRuntimeEnvironmentState(appMocks.userDataDir).available).toBe(false);
  });

  it.each([
    ['{ bad json', true, 'invalid-json'],
    ['[]', true, 'invalid-shape'],
    ['', true, 'empty-overrides'],
    ['{}', true, 'empty-overrides'],
    [JSON.stringify({ KIMI_BASE_URL: 'https://api.example.com' }), true, 'unknown-key'],
    [JSON.stringify({ KIMI_CODE_HOME: 'relative/path' }), true, 'invalid-home'],
    [JSON.stringify({ KIMI_CODE_BASE_URL: 'ftp://api.example.com' }), true, 'invalid-url'],
    [JSON.stringify({ KIMI_CODE_BASE_URL: 'https://user:pass@api.example.com' }), true, 'invalid-url'],
  ] as const)('rejects invalid input %s with code %s', (raw, enabled, expectedCode) => {
    let caught: unknown;
    try {
      parseRuntimeEnvironmentInput(enabled, raw);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(RuntimeEnvironmentValidationError);
    expect((caught as RuntimeEnvironmentValidationError).code).toBe(expectedCode);
  });
});
