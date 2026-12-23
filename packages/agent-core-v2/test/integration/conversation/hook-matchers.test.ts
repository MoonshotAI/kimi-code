import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { nodeShellCommand, removeDirectory } from '@moonshot-ai/testkit/fixtures';
import { bash, read, say } from '@moonshot-ai/testkit/model';
import { join, normalize } from 'pathe';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { HostProcessService, IAgentLoopService } from '#/index';

import { createCommandRunner, execEnvServices, openTestAgent, useTestkitModel, type TestAgentContext } from '../../harness';

const model = useTestkitModel();
const host = new HostProcessService();
const refuse = nodeShellCommand(`process.stdin.resume().on('end', () => { process.stderr.write('Not on this machine.'); process.exitCode = 2; });`);
const manyTools = ['Bash', ...Array.from({ length: 12 }, (_, index) => `mcp__github__repository_tool_${index}`)].join('|');
let session: TestAgentContext;
let dir: string;

beforeEach(async () => {
  dir = normalize(await mkdtemp(join(await realpath(tmpdir()), 'hook-matchers-')));
});

afterEach(async () => {
  await session.dispose();
  await removeDirectory(dir);
});

it.each([
  ['everything but one tool', '^(?!Read$)'],
  ['a group that repeats', '^(Bash|Edit)+$'],
  ['a list of tools longer than 256 characters', manyTools],
])('a script refuses the tools its matcher selects and no others: %s', async (_, matcher) => {
  const commands: string[] = [];
  const pretend = createCommandRunner('the command ran');
  session = await openTestAgent(
    execEnvServices({
      processRunner: {
        ...pretend,
        // Hook scripts really run; commands of the Bash tool only pretend to.
        spawn: async (command, args, options) => {
          if (options?.shell === true) return host.spawn(command, args, options);
          commands.push(args!.at(-1)!);
          return pretend.spawn(command, args, options);
        },
      },
    }),
    { cwd: dir, initialConfig: { hooks: [{ event: 'PreToolUse', matcher, command: refuse }] } },
    { model: model() },
  );
  await session.rpc.setPermission({ mode: 'auto' });
  await writeFile(join(dir, 'notes.txt'), 'Deploy on Friday.');

  model().script(read({ path: join(dir, 'notes.txt') }), bash('make deploy'), say('Done.'));
  await session.rpc.prompt({ input: [{ type: 'text', text: 'Deploy.' }] });
  await session.get(IAgentLoopService).settled();

  expect(commands).toEqual([]);
  expect(model().requests('main').at(-1)!.texts('tool')).toEqual([
    expect.stringContaining('Deploy on Friday.'),
    expect.stringContaining('Not on this machine.'),
  ]);
});
