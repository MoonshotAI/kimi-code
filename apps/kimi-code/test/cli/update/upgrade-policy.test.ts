import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { runForcedUpgradePreflight } from '#/cli/update/forced';
import { readCachedUpgradePolicy, refreshUpgradePolicy } from '#/cli/update/upgrade-policy';
import { getUpgradePolicyFile } from '#/utils/paths';
import { resetKimiRegionCache } from '#/utils/region';

const prompt = vi.hoisted(() => vi.fn());
const refreshes = vi.hoisted((): Promise<unknown>[] => []);

vi.mock('#/cli/update/forced-prompt', () => ({ promptForForcedUpgradeChoice: prompt }));
vi.mock(import('#/cli/update/upgrade-policy'), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    refreshUpgradePolicy: () => {
      const refresh = actual.refreshUpgradePolicy();
      refreshes.push(refresh);
      return refresh;
    },
  };
});
vi.mock('#/cli/update/source', () => ({ detectInstallSource: async () => 'npm-global' }));
vi.mock('#/cli/update/refresh', () => ({
  refreshUpdateCache: async () => ({ source: 'cdn', channel: 'latest', checkedAt: null, latest: '9.0.0', manifest: null }),
}));

let home: string;
let respond: () => Promise<Response>;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'kimi-upgrade-policy-'));
  vi.stubEnv('KIMI_CODE_HOME', home);
  vi.stubEnv('KIMI_CODE_UPDATE_CHANNEL', '');
  vi.stubEnv('KIMI_CODE_BASE_URL', 'http://kimi-services.example.test');
  vi.stubEnv('KIMI_CODE_OAUTH_HOST', 'https://auth.kimi.com');
  resetKimiRegionCache();
  prompt.mockReset().mockResolvedValue('skip');
  vi.stubGlobal('fetch', () => respond());
});

afterEach(async () => {
  await Promise.all(refreshes.splice(0));
  resetKimiRegionCache();
  rmSync(home, { recursive: true, force: true });
});

const minimum = (version: string) => async () =>
  Response.json({ name: 'client_upgrade_policy', config: { cli_min_version: version } });
const notConfigured = async () => Response.json({ error: {} }, { status: 404 });
const unavailable = async () => Response.json({}, { status: 503 });
const start = (version: string) => runForcedUpgradePreflight(version, { isTTY: true });

async function remember(answer: () => Promise<Response>): Promise<void> {
  respond = answer;
  await refreshUpgradePolicy();
}

function heldAnswer() {
  const answer = Promise.withResolvers<Response>();
  respond = async () => (await answer.promise).clone();
  return answer;
}

it('waits for the answer on the first launch', async () => {
  respond = minimum('2.0.0');

  await expect(start('1.0.0')).resolves.toBe('skip-passive');
  expect(prompt).toHaveBeenCalledOnce();
});

it('starts before the answer arrives and applies a new minimum on the next launch', async () => {
  await remember(minimum('1.0.0'));
  const answer = heldAnswer();

  await expect(start('1.0.0')).resolves.toBe('continue');

  answer.resolve(await minimum('2.0.0')());
  await vi.waitFor(async () => {
    expect(await readCachedUpgradePolicy()).toMatchObject({ cliMinVersion: '2.0.0' });
  });
  await expect(start('1.0.0')).resolves.toBe('skip-passive');
});

it('starts before the answer arrives when the service had no policy last time', async () => {
  await remember(notConfigured);
  const answer = heldAnswer();

  await expect(start('1.0.0')).resolves.toBe('continue');
  answer.resolve(await notConfigured());
});

it('compares the remembered minimum with the version that is running now', async () => {
  await remember(minimum('2.0.0'));
  const answer = heldAnswer();

  await expect(start('2.0.0')).resolves.toBe('continue');
  expect(prompt).not.toHaveBeenCalled();
  answer.resolve(await unavailable());
});

it('asks again before blocking, so a withdrawn minimum does not block', async () => {
  await remember(minimum('2.0.0'));
  respond = notConfigured;

  await expect(start('1.0.0')).resolves.toBe('continue');
  expect(prompt).not.toHaveBeenCalled();
});

it('keeps the last policy when the refresh fails', async () => {
  await remember(minimum('2.0.0'));
  await remember(unavailable);

  expect(await readCachedUpgradePolicy()).toMatchObject({ cliMinVersion: '2.0.0' });
});

it('ignores an unreadable policy file and one from another region', async () => {
  await remember(minimum('1.0.0'));
  vi.stubEnv('KIMI_CODE_OAUTH_HOST', 'https://auth.kimi.ai');
  resetKimiRegionCache();
  expect(await readCachedUpgradePolicy()).toBeUndefined();

  mkdirSync(dirname(getUpgradePolicyFile()), { recursive: true });
  writeFileSync(getUpgradePolicyFile(), '{"broken"');
  expect(await readCachedUpgradePolicy()).toBeUndefined();
});
