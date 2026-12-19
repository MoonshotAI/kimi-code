import { say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { cwdServer, PROJECT_SERVERS, preparePrint, SESSIONS } from '../helpers/print-mcp';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

test.for(SESSIONS)('kimi -p names the project MCP servers it skips for a session $session of an untrusted project', { timeout: 90_000 }, async (session, { model, testHome }) => {
  model.script(say('done'));
  const { started, start, startLog } = await preparePrint(model, testHome);
  const skipped = PROJECT_SERVERS[session.servers].map((name) => {
    const server = cwdServer(name, startLog);
    return `${name} (stdio: ${[server.command, ...server.args].join(' ')})`;
  });

  const cli = start(session, { KIMI_CODE_TRUST_WORKSPACE: undefined });
  const exit = await cli.closed;

  expect(exit.code, cli.stderrTail()).toBe(0);
  expect(cli.stderrTail()).toContain(
    `skipped ${skipped.length} project-level MCP ${skipped.length === 1 ? 'server' : 'servers'}: ${skipped.join(', ')}.\n`,
  );
  expect((await started()).filter((line) => !line.startsWith('user '))).toEqual([]);
});
