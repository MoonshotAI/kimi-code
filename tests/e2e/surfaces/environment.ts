import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { kimiCliEnv, UNIT_TEST_SWITCHES, type TestHome } from '@moonshot-ai/testkit/fixtures';
import type { KimiAccount } from '@moonshot-ai/testkit/model';

const USER_DEFAULTS: Readonly<Record<string, undefined>> = Object.fromEntries(Object.keys(UNIT_TEST_SWITCHES).map((name) => [name, undefined]));

export function clockFileOf(home: TestHome): string {
  return join(home.root, 'clock.txt');
}

export function accountEnv(account: KimiAccount | undefined): Record<string, string> {
  return account === undefined ? {} : { KIMI_CODE_OAUTH_HOST: account.oauthHost, KIMI_CODE_BASE_URL: account.baseUrl };
}

export function productEnv(home: TestHome, set: Readonly<Record<string, string | undefined>> = {}, account?: KimiAccount): Record<string, string> {
  const clock = clockFileOf(home);
  return kimiCliEnv(home, { ...USER_DEFAULTS, ...(existsSync(clock) ? { KIMI_CODE_CLOCK_FILE: clock } : {}), ...accountEnv(account), ...set });
}
