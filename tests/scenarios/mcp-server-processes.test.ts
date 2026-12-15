import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { fakeMcpServer, readMcpStarts } from '@moonshot-ai/testkit/fixtures';
import { say } from '@moonshot-ai/testkit/model';
import { afterAll, expect, test as base } from 'vitest';

import { scenarioFixtures, type ScenarioFixtures } from './support/scenario';

const dir = mkdtempSync(join(tmpdir(), 'kimi-mcp-dropping-'));
const startLog = join(dir, 'starts.jsonl');
const dropSignal = join(dir, 'drop');

const test = base.extend<ScenarioFixtures>(
  scenarioFixtures({
    mcpServers: {
      dropping: fakeMcpServer('dropping', { tools: [{ name: 'ping' }], startLog, closeStdoutAfterConnect: { whenFile: dropSignal } }),
    },
    config: { extra: { mcp: { reconnect_initial_delay_ms: 50, reconnect_max_delay_ms: 100 } } },
  }),
);

afterAll(async () => {
  for (const pid of await runningServers()) process.kill(pid, 'SIGKILL');
  rmSync(dir, { recursive: true, force: true });
});

async function runningServers(): Promise<readonly number[]> {
  return (await readMcpStarts(startLog)).map((start) => start.pid).filter((pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  });
}

test.skipIf(process.platform === 'win32')('a stdio MCP server that keeps closing its output is replaced instead of piling up', async ({ kap, model }) => {
  const { id } = await kap.createSession();
  model.script(say('ok'));
  await kap.prompt(id, 'hi');
  await kap.waitIdle(id);
  await expect.poll(async () => (await readMcpStarts(startLog)).length).toBeGreaterThanOrEqual(1);

  writeFileSync(dropSignal, '');
  await expect.poll(async () => (await readMcpStarts(startLog)).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(5);
  rmSync(dropSignal);

  await expect.poll(async () => (await runningServers()).length, { timeout: 10_000 }).toBeLessThanOrEqual(1);
}, 40_000);
