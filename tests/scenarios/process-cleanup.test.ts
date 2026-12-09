import { join } from 'node:path';

import {
  childProcessTree,
  createTestHome,
  describeProcess,
  FAKE_MCP_SERVER,
  fakeMcpServer,
  listProcesses,
  mergeKimiConfig,
  stopProcesses,
  TIMEOUTS,
  writeKimiConfig,
  writeMcpConfig,
  type ProcessEntry,
} from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { agent, bash, fakeModelConfig, say } from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

const test = base.extend<ModelFixtures>(modelFixtures());

const BACKGROUND_COMMAND = 'sleep 600';
const SUBAGENT_COMMAND = 'sleep 601';
const AMPERSAND_COMMAND = 'sleep 6021';
const EXPECTED = {
  'the MCP server': FAKE_MCP_SERVER,
  "the agent's background command": BACKGROUND_COMMAND,
  "the subagent's running command": SUBAGENT_COMMAND,
};

function missingFrom(tree: readonly ProcessEntry[]): readonly string[] {
  return Object.entries(EXPECTED).flatMap(([what, text]) => (tree.some((entry) => entry.command.includes(text)) ? [] : [what]));
}

test('closing the server mid-turn ends an MCP server that outlives its input, the background command and the command a subagent is running', { timeout: 3 * TIMEOUTS.server }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('process-cleanup');
  try {
    await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model), { defaultPermissionMode: 'yolo' }));
    await writeMcpConfig(join(home.dataDir, 'mcp.json'), { probe: fakeMcpServer('probe', { tools: [{ name: 'ping' }], outliveStdin: true }) });
    const server = await KapProcess.start({ home });
    try {
      const { id } = await server.createSession();
      model.script(
        bash({ command: BACKGROUND_COMMAND, run_in_background: true, description: 'Keep a server running' }),
        agent({ prompt: 'Run the long command.', description: 'runner' }),
      );
      model.lane('subagent').script(bash(SUBAGENT_COMMAND));
      await server.prompt(id, 'Start the long commands.');
      await expect
        .poll(
          async () => {
            const tree = await childProcessTree(server.pid);
            return { missing: missingFrom(tree), processes: tree.map(describeProcess) };
          },
          { timeout: TIMEOUTS.server, interval: 200 },
        )
        .toMatchObject({ missing: [] });
    } finally {
      await server.close();
    }
  } finally {
    await home.remove();
  }
});

async function runningAmpersandCommand(): Promise<readonly ProcessEntry[]> {
  return (await listProcesses()).filter((entry) => entry.command === AMPERSAND_COMMAND);
}

test.skipIf(process.platform === 'win32')('a command the agent started with & keeps running after the turn and ends when the server closes', { timeout: 3 * TIMEOUTS.server }, async ({ model }) => {
  await model.listen();
  const home = await createTestHome('ampersand-cleanup');
  let started: readonly ProcessEntry[] = [];
  try {
    await writeKimiConfig(home.dataDir, mergeKimiConfig(fakeModelConfig(model), { defaultPermissionMode: 'yolo' }));
    const server = await KapProcess.start({ home });
    try {
      const { id } = await server.createSession();
      model.script(bash(`${AMPERSAND_COMMAND} > /dev/null 2>&1 &`), say('Started.'));
      await server.prompt(id, 'Start the long command in the background with &.');
      await server.waitIdle(id);
      started = await runningAmpersandCommand();
      expect(started.map(describeProcess)).not.toEqual([]);
    } finally {
      await server.close();
    }
    await expect.poll(async () => (await runningAmpersandCommand()).map(describeProcess), { timeout: TIMEOUTS.wait }).toEqual([]);
  } finally {
    await stopProcesses(started);
    await home.remove();
  }
});
