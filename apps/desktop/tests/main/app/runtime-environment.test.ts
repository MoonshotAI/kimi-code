import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const appMocks = vi.hoisted(() => ({
  version: '1.40.0-canary.1',
  isPackaged: true,
  userDataDir: '',
  relaunchEnv: [] as Array<string | undefined>,
}));

vi.mock('electron', () => ({
  app: {
    getVersion: () => appMocks.version,
    get isPackaged() {
      return appMocks.isPackaged;
    },
    getPath: (name: string) => (name === 'userData' ? appMocks.userDataDir : `/tmp/${name}`),
    relaunch: () => {
      appMocks.relaunchEnv.push(process.env['KIMI_CODE_HOME']);
    },
  },
}));

vi.mock('../../../src/main/app/deep-link', () => ({ extractDeepLink: () => undefined }));
vi.mock('../../../src/main/app/launch-state', () => ({ markCleanExit: () => {} }));

import { relaunchDesktop } from '../../../src/main/app/relaunch';
import {
  applyRuntimeEnvironmentOverrides,
  captureOriginalRuntimeEnvironment,
  expandRuntimeHome,
  getRuntimeEnvironmentState,
  parseRuntimeEnvironmentInput,
  readRuntimeEnvironment,
  restoreRuntimeEnvironmentForRelaunch,
  runtimeEnvironmentFilePath,
  RuntimeEnvironmentValidationError,
  writeRuntimeEnvironment,
} from '../../../src/main/app/runtime-environment';
import { RUNTIME_ENVIRONMENT_KEYS } from '../../../src/shared/runtime-environment';

const ENV_SNAPSHOT_KEYS = [...RUNTIME_ENVIRONMENT_KEYS, 'KIMI_DESKTOP_ORIGINAL_ENV'] as const;

describe('runtime-environment persistence and process env management', () => {
  let tempDir = '';
  let fakeHome = '';

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'kimi-runtime-env-'));
    fakeHome = join(tempDir, 'home-bob');
    appMocks.userDataDir = join(tempDir, 'userData');
    appMocks.version = '1.40.0-canary.1';
    appMocks.isPackaged = true;
    appMocks.relaunchEnv = [];
    for (const key of ENV_SNAPSHOT_KEYS) vi.stubEnv(key, undefined);
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('normalizes portable home paths, UTF-8 BOM + CRLF, and reads legacy flat runtime-environment.json', () => {
    expect(
      parseRuntimeEnvironmentInput(
        true,
        '\uFEFF{\r\n  "KIMI_CODE_HOME": "$HOME/.kimi-code-test",\r\n  "KIMI_CODE_BASE_URL": "https://api.example.com/coding/v1"\r\n}\r\n',
      ),
    ).toEqual({
      enabled: true,
      overrides: {
        KIMI_CODE_HOME: '~/.kimi-code-test',
        KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1',
      },
    });
    expect(
      parseRuntimeEnvironmentInput(true, JSON.stringify({ KIMI_CODE_HOME: '%USERPROFILE%\\.kimi-code-test' })),
    ).toEqual({
      enabled: true,
      overrides: { KIMI_CODE_HOME: '~/.kimi-code-test' },
    });
    expect(parseRuntimeEnvironmentInput(false, '')).toEqual({ enabled: false, overrides: {} });
    expect(expandRuntimeHome('~', fakeHome)).toBe(resolve(fakeHome));

    mkdirSync(appMocks.userDataDir, { recursive: true });
    writeFileSync(
      runtimeEnvironmentFilePath(appMocks.userDataDir),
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
    const overrides = {
      KIMI_CODE_HOME: '~/.kimi-code-test',
      KIMI_CODE_OAUTH_HOST: 'https://auth-test.example.com',
      KIMI_CODE_BASE_URL: 'https://api-test.example.com/coding/v1',
    };

    writeRuntimeEnvironment({ enabled: true, overrides }, appMocks.userDataDir);
    captureOriginalRuntimeEnvironment();
    applyRuntimeEnvironmentOverrides(appMocks.userDataDir, fakeHome);
    expect(process.env['KIMI_CODE_HOME']).toBe(resolve(fakeHome, '.kimi-code-test'));
    expect(process.env['KIMI_CODE_OAUTH_HOST']).toBe('https://auth-test.example.com');
    expect(process.env['KIMI_CODE_BASE_URL']).toBe('https://api-test.example.com/coding/v1');

    writeRuntimeEnvironment({ enabled: false, overrides }, appMocks.userDataDir);
    restoreRuntimeEnvironmentForRelaunch();
    captureOriginalRuntimeEnvironment();
    applyRuntimeEnvironmentOverrides(appMocks.userDataDir, fakeHome);

    expect(process.env['KIMI_CODE_HOME']).toBeUndefined();
    expect(process.env['KIMI_CODE_OAUTH_HOST']).toBe('https://shell-inherited.example.com');
    expect(process.env['KIMI_CODE_BASE_URL']).toBeUndefined();
    expect(readRuntimeEnvironment(appMocks.userDataDir)).toEqual({ enabled: false, overrides });
  });

  it('keeps the launcher-provided KIMI_CODE_HOME when a parent Desktop leaked an env snapshot', () => {
    const launcherHome = resolve(fakeHome, '.kimi-code-launcher');
    vi.stubEnv(
      'KIMI_DESKTOP_ORIGINAL_ENV',
      JSON.stringify(Object.fromEntries(RUNTIME_ENVIRONMENT_KEYS.map((key) => [key, null]))),
    );
    vi.stubEnv('KIMI_CODE_HOME', launcherHome);

    captureOriginalRuntimeEnvironment();
    applyRuntimeEnvironmentOverrides(appMocks.userDataDir, fakeHome);

    expect(process.env['KIMI_CODE_HOME']).toBe(launcherHome);
  });

  it('keeps the original env snapshot out of process.env and restores it before every relaunch', () => {
    const launcherHome = resolve(fakeHome, '.kimi-code-launcher');
    vi.stubEnv('KIMI_CODE_HOME', launcherHome);
    writeRuntimeEnvironment(
      { enabled: true, overrides: { KIMI_CODE_HOME: '~/.kimi-code-test' } },
      appMocks.userDataDir,
    );

    captureOriginalRuntimeEnvironment();
    applyRuntimeEnvironmentOverrides(appMocks.userDataDir, fakeHome);
    expect(process.env['KIMI_CODE_HOME']).toBe(resolve(fakeHome, '.kimi-code-test'));
    expect(process.env['KIMI_DESKTOP_ORIGINAL_ENV']).toBeUndefined();

    relaunchDesktop();
    expect(appMocks.relaunchEnv).toEqual([launcherHome]);
  });

  it('surfaces loadError on malformed JSON without crashing and ignores overrides on packaged stable', () => {
    mkdirSync(appMocks.userDataDir, { recursive: true });
    const brokenRaw = '{\n  "KIMI_CODE_BASE_URL": trailing-comma\n}';
    writeFileSync(runtimeEnvironmentFilePath(appMocks.userDataDir), brokenRaw, 'utf8');

    expect(() => applyRuntimeEnvironmentOverrides(appMocks.userDataDir, fakeHome)).not.toThrow();
    expect(getRuntimeEnvironmentState(appMocks.userDataDir)).toMatchObject({
      available: true,
      appliedEnabled: false,
      rawJson: brokenRaw,
    });
    expect(getRuntimeEnvironmentState(appMocks.userDataDir).loadError).toBeTruthy();

    writeRuntimeEnvironment(
      { enabled: true, overrides: { KIMI_CODE_BASE_URL: 'https://api.example.com/coding/v1' } },
      appMocks.userDataDir,
    );
    appMocks.version = '1.40.0';
    applyRuntimeEnvironmentOverrides(appMocks.userDataDir, fakeHome);
    expect(process.env['KIMI_CODE_BASE_URL']).toBeUndefined();
    expect(getRuntimeEnvironmentState(appMocks.userDataDir).available).toBe(false);
  });

  it('applies independent SSO endpoints and a text client ID without changing Kimi endpoints', () => {
    vi.stubEnv('KIMI_CODE_OAUTH_HOST', 'https://auth.example.com');
    const input = parseRuntimeEnvironmentInput(true, JSON.stringify({
      AGENTRUNS_OAUTH_HOST: ' https://sso.example.com ',
      AGENTRUNS_OAUTH_CLIENT_ID: ' example-desktop ',
    }));
    expect(input.overrides).toEqual({
      AGENTRUNS_OAUTH_HOST: 'https://sso.example.com',
      AGENTRUNS_OAUTH_CLIENT_ID: 'example-desktop',
    });
    writeRuntimeEnvironment(input, appMocks.userDataDir);
    captureOriginalRuntimeEnvironment();
    applyRuntimeEnvironmentOverrides(appMocks.userDataDir, fakeHome);
    expect(process.env['AGENTRUNS_OAUTH_HOST']).toBe('https://sso.example.com');
    expect(process.env['AGENTRUNS_OAUTH_CLIENT_ID']).toBe('example-desktop');
    expect(process.env['KIMI_CODE_OAUTH_HOST']).toBe('https://auth.example.com');

    restoreRuntimeEnvironmentForRelaunch();
    expect(process.env['AGENTRUNS_OAUTH_HOST']).toBeUndefined();
    expect(process.env['AGENTRUNS_OAUTH_CLIENT_ID']).toBeUndefined();
    expect(process.env['KIMI_CODE_OAUTH_HOST']).toBe('https://auth.example.com');
  });

  it.each([
    [{ AGENTRUNS_OAUTH_HOST: 'ftp://sso.example.com' }, 'AGENTRUNS_OAUTH_HOST', 'invalid-url'],
    [{ AGENTRUNS_OAUTH_HOST: 'https://user:pass@sso.example.com' }, 'AGENTRUNS_OAUTH_HOST', 'invalid-url'],
    [{ AGENTRUNS_OAUTH_CLIENT_ID: 42 }, 'AGENTRUNS_OAUTH_CLIENT_ID', 'invalid-shape'],
  ])('reports the field for invalid SSO configuration %j', (input, field, code) => {
    expect(() => parseRuntimeEnvironmentInput(true, JSON.stringify(input))).toThrow(
      expect.objectContaining({ name: 'RuntimeEnvironmentValidationError', field, code }),
    );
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
