import { access, mkdir, symlink, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';

import { ripgrepPath } from '@moonshot-ai/testkit/fixtures';
import { glob, grep, read, say, write } from '@moonshot-ai/testkit/model';
import { afterEach, expect, test as base, vi } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const REASON = 'Keys stay private.';
const test = base.extend<ScenarioFixtures>(scenarioFixtures({
  config: {
    extra: {
      permission: {
        rules: ['Read(secrets/**)', 'Write(secrets/**)'].map((pattern) => ({ decision: 'deny', pattern, reason: REASON })),
      },
    },
  },
}));

test('files that the user config denies can be neither read nor written, not even through a link', async ({ kap, model }) => {
  const { workspace } = kap.home;
  await mkdir(join(workspace, 'secrets'));
  await writeFile(join(workspace, 'secrets', '.token'), 'MARK-secret\n');
  await writeFile(join(workspace, 'open.txt'), 'MARK-public\n');
  await symlink(join(workspace, 'secrets'), join(workspace, 'shortcut'), 'junction');
  const session = await kap.createSession();
  model.script(
    read('secrets/.token'),
    read('shortcut/.token'),
    write({ path: 'shortcut/new.txt', content: 'new' }),
    read('open.txt'),
    say('Done.'),
  );

  await kap.prompt(session.id, 'Look around.');
  await kap.waitIdle(session.id);

  const results = model.requests('main').at(-1)!.texts('tool');
  expect(results).toHaveLength(4);
  for (const refused of results.slice(0, 3)) expect(refused).toContain(REASON);
  expect(results[3]).toContain('MARK-public');
  expect(results.join('\n')).not.toContain('MARK-secret');
  await expect(access(join(workspace, 'secrets', 'new.txt'))).rejects.toThrow();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

test('searches leave out files that the user config denies, even when they start inside a link', async ({ kap, model }) => {
  vi.stubEnv('PATH', `${dirname(await ripgrepPath())}${delimiter}${process.env['PATH'] ?? ''}`);
  const { workspace } = kap.home;
  await mkdir(join(workspace, 'secrets'));
  await writeFile(join(workspace, 'secrets', '.token'), 'MARK-secret\n');
  await writeFile(join(workspace, 'open.txt'), 'MARK-public\n');
  await symlink(join(workspace, 'secrets'), join(workspace, 'shortcut'), 'junction');
  const session = await kap.createSession();
  model.script(
    grep({ pattern: 'MARK', output_mode: 'content' }),
    glob('**'),
    grep({ pattern: 'MARK', path: 'shortcut', output_mode: 'content' }),
    glob({ pattern: '*', path: 'shortcut' }),
    say('Done.'),
  );

  await kap.prompt(session.id, 'Search.');
  await kap.waitIdle(session.id);

  const results = model.requests('main').at(-1)!.texts('tool');
  expect(results).toHaveLength(4);
  expect(results[0]).toContain('MARK-public');
  expect(results[1]).toContain('open.txt');
  for (const result of results) expect(result).not.toMatch(/MARK-secret|\.token/);
});
