import { readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { installKimiCliSession, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { detectPendingMigration } from '#/migration/detect-pending';
import { MIGRATE_HEADLESS_EXIT, runHeadlessMigrate } from '#/migration/run-headless';

const test = base.extend<HomeFixtures>(homeFixtures());

function migrate(home: TestHome, configOnly: boolean, lines: string[]) {
  return runHeadlessMigrate(
    { configOnly },
    { env: {}, userHome: home.home, targetHome: home.dataDir, write: line => lines.push(line) },
  );
}

test('tells the user to retry explicitly if a previous import suppresses the startup prompt', async ({ testHome }) => {
  await installKimiCliSession(testHome, { prompt: 'First question', answer: 'First answer' });
  expect(await migrate(testHome, false, [])).toBe(MIGRATE_HEADLESS_EXIT.success);
  const sessions = join(testHome.dataDir, 'sessions');
  const files = await readdir(sessions, { recursive: true });
  const state = files.find(file => file.endsWith('state.json'));
  if (!state) throw new Error('Missing imported session state');
  await rm(join(sessions, state));

  const lines: string[] = [];
  expect(await migrate(testHome, false, lines)).toBe(MIGRATE_HEADLESS_EXIT.incomplete);
  const sourceHome = join(testHome.home, '.kimi');
  expect(await detectPendingMigration({ sourceHome, targetHome: testHome.dataDir })).toBeNull();
  expect(lines.at(-1)).toContain('kimi migrate --run');
  expect(lines.at(-1)).not.toContain('next launch');
});

test('keeps the retry limited to config when the user opted out of importing sessions', async ({ testHome }) => {
  await installKimiCliSession(testHome, { prompt: 'First question', answer: 'First answer' });
  const config = join(testHome.home, '.kimi', 'config.toml');
  await writeFile(config, 'default_thinking = true\n');
  expect(await migrate(testHome, true, [])).toBe(MIGRATE_HEADLESS_EXIT.success);
  await writeFile(config, 'invalid =');

  const lines: string[] = [];
  expect(await migrate(testHome, true, lines)).toBe(MIGRATE_HEADLESS_EXIT.incomplete);
  expect(lines.at(-1)).toContain('kimi migrate --run --config-only');
});
