import { TIMEOUTS, until } from '@moonshot-ai/testkit/fixtures';
import { held, say } from '@moonshot-ai/testkit/model';
import { homeFixtures, modelFixtures, type HomeFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { PROJECT_SERVERS, preparePrint, SESSIONS } from '../helpers/print-mcp';

const test = base.extend<HomeFixtures & ModelFixtures>({ ...homeFixtures(), ...modelFixtures() });

test.for(SESSIONS)('kimi -p starts the MCP servers of a session $session once and no others', { timeout: 90_000 }, async (session, { model, testHome }) => {
  model.script(held('answer', say('done')));
  const { dirs, started, start } = await preparePrint(model, testHome);
  const servers = [...PROJECT_SERVERS[session.servers], 'user'];

  const cli = start(session);
  await model.hold('answer').reached({ timeoutMs: TIMEOUTS.server });
  await until('every expected MCP server started', async () => {
    const lines = await started();
    return servers.every((name) => lines.some((line) => line.startsWith(`${name} `)));
  }, { timeoutMs: TIMEOUTS.server });
  model.hold('answer').release();
  const exit = await cli.closed;

  expect(exit.code, cli.stderrTail()).toBe(0);
  expect(await started()).toEqual(servers.map((name) => `${name} ${dirs[session.servers]}`).toSorted());
});
