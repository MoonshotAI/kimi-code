import { join } from 'node:path';

import {
  childProcessTree,
  createTestHome,
  describeProcess,
  FAKE_MCP_SERVER,
  fakeMcpServer,
  mergeKimiConfig,
  TIMEOUTS,
  writeKimiConfig,
  writeMcpConfig,
  type ProcessEntry,
} from '@moonshot-ai/testkit/fixtures';
import { KapProcess } from '@moonshot-ai/testkit/kap';
import { agent, bash, fakeModelConfig } from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

const test = base.extend<ModelFixtures>(modelFixtures());

const BACKGROUND_COMMAND = 'sleep 600';
const SUBAGENT_COMMAND = 'sleep 601';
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
