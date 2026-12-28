import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { kimiCliCommand, kimiCliEnv, kimiServiceStubs, TestProcess, TIMEOUTS, writeKimiConfig } from '@moonshot-ai/testkit/fixtures';
import { bash, edit, fakeModelConfig, read, say, type RequestFacts } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, onTestFinished, test as base } from 'vitest';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

const ROUNDS = 10;
const AT_ONCE = 2;
const STEPS = [read('version.txt'), edit({ path: 'version.txt', old_string: '1.0.0', new_string: '1.1.0' }), bash('echo checked > result.txt'), say('Bumped.')];

test('kimi -p exits with 0 every time it edits a file, runs a command and saves the session', { timeout: TIMEOUTS.server * ROUNDS }, async ({ model, testHome }) => {
  model.script(...Array.from({ length: ROUNDS * AT_ONCE * STEPS.length }, () => (request: RequestFacts) => STEPS[request.texts('tool').length]!));
  await model.listen();

  async function run(name: string): Promise<string> {
    const home = { ...testHome, dataDir: join(testHome.root, name, 'data'), workspace: join(testHome.root, name, 'project') };
    await mkdir(home.dataDir, { recursive: true });
    await mkdir(home.workspace, { recursive: true });
    await writeFile(join(home.workspace, 'version.txt'), '1.0.0\n');
    await writeKimiConfig(home.dataDir, fakeModelConfig(model));
    const cli = TestProcess.start({
      label: `kimi -p ${name}`,
      command: kimiCliCommand(),
      args: ['-p', 'Bump the version.'],
      cwd: home.workspace,
      env: kimiCliEnv(home),
      logDir: testHome.root,
      fetchStubs: kimiServiceStubs(),
    });
    onTestFinished(async () => {
      await cli.forceKill();
    });
    const { code } = await cli.closed;
    expect(await readFile(join(home.workspace, 'version.txt'), 'utf8')).toBe('1.1.0\n');
    expect(cli.stdoutTail()).toBe('• Bumped.\n\n');
    return `exit ${String(code)}${cli.stderrTail().includes('Session history was not fully saved') ? ', history reported as not saved' : ''}`;
  }

  const ends: string[] = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    ends.push(...(await Promise.all(Array.from({ length: AT_ONCE }, (_, index) => run(`run-${round}-${index}`)))));
  }

  expect(ends).toEqual(Array.from({ length: ROUNDS * AT_ONCE }, () => 'exit 0'));
});
