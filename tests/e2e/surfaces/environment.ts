import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { kimiCliEnv, UNIT_TEST_SWITCHES, type TestHome } from '@moonshot-ai/testkit/fixtures';

import type { KimiAccount } from '../support/verbs';

const CODE_COVERAGE_ENV = 'E2E_CODE_COVERAGE_DIR';

const USER_DEFAULTS: Readonly<Record<string, undefined>> = Object.fromEntries(Object.keys(UNIT_TEST_SWITCHES).map((name) => [name, undefined]));

export function clockFileOf(home: TestHome): string {
  return join(home.root, 'clock.txt');
}

export function productEnv(home: TestHome, account: KimiAccount | undefined, set: Readonly<Record<string, string | undefined>> = {}): Record<string, string> {
  const clock = clockFileOf(home);
  const services = account === undefined ? {} : { KIMI_CODE_BASE_URL: account.baseUrl, KIMI_CODE_OAUTH_HOST: account.oauthHost };
  return kimiCliEnv(home, { ...USER_DEFAULTS, ...codeCoverageEnv(), ...(existsSync(clock) ? { KIMI_CODE_CLOCK_FILE: clock } : {}), ...services, ...set });
}

function codeCoverageEnv(): Record<string, string> {
  const directory = process.env[CODE_COVERAGE_ENV];
  return directory === undefined || directory === '' ? {} : { NODE_V8_COVERAGE: directory };
}
