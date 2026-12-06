import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect } from 'bun:test';
import { fakeMcpServer, readMcpStarts, until } from '@moonshot-ai/testkit/fixtures';
import { say } from '@moonshot-ai/testkit/model';

import { scenarioTest } from './support/scenario';

const dir = mkdtempSync(join(tmpdir(), 'kimi-mcp-dropping-'));
const startLog = join(dir, 'starts.jsonl');
const dropSignal = join(dir, 'drop');

const test = scenarioTest(
  {
    mcpServers: {
      dropping: fakeMcpServer('dropping', {
        tools: [{ name: 'ping' }],
        startLog,
        closeStdoutAfterConnect: { whenFile: dropSignal },
      }),
    },
    config: { extra: { mcp: { reconnect_initial_delay_ms: 50, reconnect_max_delay_ms: 100 } } },
    skip: process.platform === 'win32',
  },
  40_000,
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

describe('stdio MCP server processes', () => {
  test('a stdio MCP server that keeps closing its output is replaced instead of piling up', async ({ kap, model }) => {
    const { id } = await kap.createSession();
    model.script(say('ok'));
    await kap.prompt(id, 'hi');
    await kap.waitIdle(id);
    await until(
      'the stdio server started',
      async () => {
        expect((await readMcpStarts(startLog)).length).toBeGreaterThanOrEqual(1);
        return true;
      },
      { timeoutMs: 10_000 },
    );

    writeFileSync(dropSignal, '');
    await until(
      'the server was restarted several times',
      async () => {
        expect((await readMcpStarts(startLog)).length).toBeGreaterThanOrEqual(5);
        return true;
      },
      { timeoutMs: 10_000 },
    );
    rmSync(dropSignal);

    await until(
      'the replaced servers are gone',
      async () => {
        expect((await runningServers()).length).toBeLessThanOrEqual(1);
        return true;
      },
      { timeoutMs: 10_000 },
    );
  });
});
