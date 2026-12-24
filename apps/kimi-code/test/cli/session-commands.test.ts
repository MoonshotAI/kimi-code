import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { createKimiHarness } from '@moonshot-ai/kimi-code-sdk';
import { kimiCliEnv, slashPathOf, TIMEOUTS, type TestHome } from '@moonshot-ai/testkit/fixtures';
import { homeFixtures, type HomeFixtures } from '@moonshot-ai/testkit/vitest';
import { Command } from 'commander';
import { afterEach, beforeEach, expect, test as base, vi } from 'vitest';

import { createKimiCodeHostIdentity } from '#/cli/host-identity';
import { registerExportCommand } from '#/cli/sub/export';
import { registerForkCommand } from '#/cli/sub/fork';
import { registerSessionCommand } from '#/cli/sub/session';
import { registerImportSessionsCommand } from '#/session-import/command';

const test = base.extend<HomeFixtures>(homeFixtures());

let exitCode: typeof process.exitCode;

beforeEach(() => {
  exitCode = process.exitCode;
});

afterEach(() => {
  process.exitCode = exitCode;
  vi.restoreAllMocks();
});

async function savedSession(home: TestHome, title: string): Promise<string> {
  for (const [key, value] of Object.entries(kimiCliEnv(home))) vi.stubEnv(key, value);
  vi.spyOn(process, 'cwd').mockReturnValue(home.workspace);
  const harness = createKimiHarness({ homeDir: home.dataDir, identity: createKimiCodeHostIdentity() });
  try {
    const session = await harness.createSession({ workDir: home.workspace });
    await harness.renameSession({ id: session.id, title });
    return session.id;
  } finally {
    await harness.close();
  }
}

async function run(args: readonly string[], answer?: string) {
  const text = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr'] as const) {
    vi.spyOn(process[name], 'write').mockImplementation((chunk) => {
      text[name] += String(chunk);
      return true;
    });
  }
  vi.spyOn(process, 'exit').mockImplementation((code) => {
    throw new Error(`exit ${String(code)}`);
  });
  const stdin = new PassThrough();
  if (answer !== undefined) stdin.write(`${answer}\n`);
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as unknown as typeof process.stdin);
  const program = new Command();
  registerSessionCommand(program);
  registerForkCommand(program);
  registerExportCommand(program);
  registerImportSessionsCommand(program);
  const error = await program.parseAsync(['node', 'kimi', ...args]).then(() => undefined, (reason: unknown) => (reason instanceof Error ? reason.message : reason));
  stdin.destroy();
  return { ...text, error };
}

async function listed(...args: string[]): Promise<{ id: string; title?: string }[]> {
  const result = await run(['session', 'list', '--json', ...args]);
  expect(result.error).toBeUndefined();
  return JSON.parse(result.stdout) as { id: string; title?: string }[];
}

test('kimi fork asks about the latest session here and copies it only after a yes', { timeout: TIMEOUTS.server }, async ({ testHome }) => {
  const id = await savedSession(testHome, 'Fix the parser');

  const declined = await run(['fork'], 'n');
  expect(declined).toMatchObject({ error: undefined, stdout: 'Fork cancelled.\n' });
  expect(declined.stderr).toContain(`Fork previous session "Fix the parser (${id})"? [Y/n] `);
  expect((await listed()).map((session) => session.id)).toEqual([id]);

  const forked = await run(['fork'], '');
  const copy = /^Forked to (\S+) \("(.+)"\) in \d+ms\n$/.exec(forked.stdout);
  expect(copy).not.toBeNull();
  expect(await listed()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id, title: 'Fix the parser' }),
    expect.objectContaining({ id: copy?.[1], title: copy?.[2] }),
  ]));
  expect(await listed('--limit', '1')).toHaveLength(1);
});

test('kimi export asks about the latest session here and writes the archive only after a yes', { timeout: TIMEOUTS.server }, async ({ testHome }) => {
  const id = await savedSession(testHome, 'Fix the parser');
  const archive = join(testHome.workspace, 'session.zip');

  const declined = await run(['export', '-o', archive], 'no');
  expect(declined).toMatchObject({ error: undefined, stdout: 'Export cancelled.\n' });
  expect(declined.stderr).toContain(`Export previous session "Fix the parser (${id})"? [Y/n] `);
  await expect(stat(archive)).rejects.toThrow('ENOENT');

  expect(await run(['export', '-o', archive], 'YES')).toMatchObject({ error: undefined, stdout: `${slashPathOf(archive)}\n` });
  expect((await stat(archive)).size).toBeGreaterThan(0);
});

test('kimi import-sessions refuses to run without a terminal', async () => {
  expect(await run(['import-sessions'])).toMatchObject({
    error: undefined,
    stdout: '',
    stderr: 'kimi import-sessions needs an interactive terminal.\n',
  });
  expect(process.exitCode).toBe(1);
});
