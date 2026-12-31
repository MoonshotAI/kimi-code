import { existsSync } from 'node:fs';
import { delimiter, join, win32 } from 'node:path';

import { kimiCliEnv, UNIT_TEST_SWITCHES, type TestHome } from '@moonshot-ai/testkit/fixtures';

import type { KimiAccount } from '../support/verbs';

const CODE_COVERAGE_ENV = 'E2E_CODE_COVERAGE_DIR';

const USER_DEFAULTS: Readonly<Record<string, undefined>> = Object.fromEntries(Object.keys(UNIT_TEST_SWITCHES).map((name) => [name, undefined]));

export function clockFileOf(home: TestHome): string {
  return join(home.root, 'clock.txt');
}

export function cronClockFileOf(home: TestHome): string {
  return join(home.root, 'cron-clock.txt');
}

export function userBinOf(home: TestHome): string {
  return join(home.root, 'user-bin');
}

export function pathKeyOf(env: Readonly<Record<string, string>>): string {
  if (process.platform !== 'win32') return 'PATH';
  return Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
}

export function windowsProfileEnv(profile: string): Readonly<Record<string, string | undefined>> {
  const drive = win32.parse(profile).root.replace(/[\\/]+$/, '');
  return { HOME: undefined, HOMEDRIVE: drive, HOMEPATH: profile.slice(drive.length) };
}

export function productEnv(home: TestHome, account: KimiAccount | undefined, set: Readonly<Record<string, string | undefined>> = {}): Record<string, string> {
  const clock = clockFileOf(home);
  const clocks = existsSync(clock) ? { KIMI_CODE_CLOCK_FILE: clock, KIMI_CRON_CLOCK: `file:${cronClockFileOf(home)}` } : {};
  const services = account === undefined ? {} : { KIMI_CODE_BASE_URL: account.baseUrl, KIMI_CODE_OAUTH_HOST: account.oauthHost };
  const profile = process.platform === 'win32' ? windowsProfileEnv(home.home) : {};
  const env = kimiCliEnv(home, { ...USER_DEFAULTS, ...codeCoverageEnv(), ...clocks, ...services, ...profile, ...set });
  const bin = userBinOf(home);
  if (existsSync(bin)) {
    const key = pathKeyOf(env);
    env[key] = [bin, env[key] ?? ''].join(delimiter);
  }
  return env;
}

function codeCoverageEnv(): Record<string, string> {
  const directory = process.env[CODE_COVERAGE_ENV];
  return directory === undefined || directory === '' ? {} : { NODE_V8_COVERAGE: directory };
}
