import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  createTestHome,
  fakeMcpServer,
  kimiCliCommand,
  kimiCliEnv,
  kimiServiceStubs,
  readMcpStarts,
  TestProcess,
  TIMEOUTS,
  until,
  writeKimiConfig,
  type TestHome,
} from '@moonshot-ai/testkit/fixtures';
import { describe, expect, it } from 'vitest';

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

interface Spawned {
  acp?: TestProcess;
  mcpPid?: number;
}

async function startAcpWithStubbornMcpServer(home: TestHome, spawned: Spawned) {
  await writeKimiConfig(home.dataDir, {
    defaultModel: 'offline',
    providers: { offline: { type: 'openai', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'YOUR_API_KEY' } },
    models: { offline: { provider: 'offline', model: 'offline-model', maxContextSize: 100_000 } },
  });
  const startLog = join(home.root, 'mcp-starts.jsonl');
  const sigtermLog = join(home.root, 'mcp-sigterm.log');
  const mcp = fakeMcpServer('stubborn', { tools: [], ignoreSigterm: true, outliveStdin: true, startLog, sigtermLog });
  const acp = TestProcess.start({
    label: 'kimi acp',
    command: kimiCliCommand(),
    args: ['acp'],
    cwd: home.workspace,
    env: kimiCliEnv(home),
    logDir: home.root,
    stdin: true,
    fetchStubs: kimiServiceStubs(),
  });
  spawned.acp = acp;
  const send = (id: number, method: string, params: unknown): void => {
    acp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  };
  const responseTo = (id: number) =>
    acp.waitForLine((line) => line.startsWith('{') && (JSON.parse(line) as { id?: number }).id === id, {
      description: `the response to request ${id}`,
    });

  send(1, 'initialize', { protocolVersion: 1, clientCapabilities: {} });
  await responseTo(1);
  send(2, 'session/new', {
    cwd: home.workspace,
    mcpServers: [{ name: 'stubborn', command: mcp.command, args: mcp.args, env: [] }],
  });
  const created = JSON.parse(await responseTo(2)) as { result?: { sessionId?: string }; error?: unknown };
  expect(created.error, acp.describe()).toBeUndefined();
  expect(created.result?.sessionId).toBeDefined();
  send(3, 'session/prompt', {
    sessionId: created.result!.sessionId,
    prompt: [{ type: 'text', text: '/mcp' }],
  });
  const listed = JSON.parse(await responseTo(3)) as { result?: { stopReason?: string }; error?: unknown };
  expect(listed.error, acp.describe()).toBeUndefined();
  expect(listed.result?.stopReason).toBe('end_turn');
  const [start] = await until('the MCP server to start', async () => {
    const starts = await readMcpStarts(startLog);
    return starts.length > 0 ? starts : undefined;
  });
  const mcpPid = start!.pid;
  spawned.mcpPid = mcpPid;
  expect(isAlive(mcpPid)).toBe(true);
  const mcpGotSigterm = () =>
    until('the MCP server to receive SIGTERM', async () => {
      const text = await readFile(sigtermLog, 'utf8').catch(() => '');
      return text.trim().length > 0;
    }, { timeoutMs: TIMEOUTS.server });
  return { acp, mcpPid, mcpGotSigterm };
}

async function withHome(prefix: string, run: (home: TestHome, spawned: Spawned) => Promise<void>) {
  const home = await createTestHome(prefix);
  const spawned: Spawned = {};
  try {
    await run(home, spawned);
  } finally {
    try {
      const { acp, mcpPid } = spawned;
      if (acp !== undefined && acp.exit() === undefined) await acp.forceKill();
      if (mcpPid !== undefined && isAlive(mcpPid)) process.kill(mcpPid, 'SIGKILL');
    } finally {
      await home.remove();
    }
  }
}

describe.skipIf(process.platform === 'win32')('kimi acp termination signals', () => {
  it(
    'closes the session on SIGTERM, stopping a stdio MCP server that ignores SIGTERM, and exits 143',
    () =>
      withHome('acp-sigterm', async (home, spawned) => {
        const { acp, mcpPid } = await startAcpWithStubbornMcpServer(home, spawned);

        process.kill(acp.pid, 'SIGTERM');
        const exit = await until('kimi acp to exit', () => acp.exit(), { timeoutMs: TIMEOUTS.server });

        expect(exit, acp.describe()).toEqual({ code: 143, signal: null });
        await until('the MCP server to be gone', () => !isAlive(mcpPid));
        expect(await acp.networkViolations()).toEqual([]);
      }),
    TIMEOUTS.server * 3,
  );

  it(
    'exits 130 at once on a SIGINT during that close and still kills the stdio MCP server',
    () =>
      withHome('acp-sigint', async (home, spawned) => {
        const { acp, mcpPid, mcpGotSigterm } = await startAcpWithStubbornMcpServer(home, spawned);

        process.kill(acp.pid, 'SIGTERM');
        await mcpGotSigterm();
        expect(acp.exit()).toBeUndefined();
        process.kill(acp.pid, 'SIGINT');
        const exit = await until('kimi acp to exit', () => acp.exit());

        expect(exit, acp.describe()).toEqual({ code: 130, signal: null });
        await until('the MCP server to be gone', () => !isAlive(mcpPid));
      }),
    TIMEOUTS.server * 3,
  );
});
