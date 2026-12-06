import { spawn } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import type { FakeMcpExit, FakeMcpProcessSpec, FakeMcpStart } from '#/fixtures/mcp';
import { serveFakeMcpCatalog } from '#/fixtures/mcp-catalog';

const LEFT_CHILD_LIFETIME_MS = 60_000;

const spec = JSON.parse(process.argv[2] ?? '') as FakeMcpProcessSpec;

if (spec.startLog !== undefined) {
  const start: FakeMcpStart = { server: spec.name, cwd: process.cwd(), pid: process.pid };
  appendFileSync(spec.startLog, `${JSON.stringify(start)}\n`);
}
if (spec.startDelayMs !== undefined) await sleep(spec.startDelayMs);
if (spec.ignoreSigterm === true) process.on('SIGTERM', () => {});
const sigtermMarker = spec.sigtermMarker;
if (sigtermMarker !== undefined) {
  const sigtermExitDelayMs = spec.sigtermExitDelayMs;
  process.on('SIGTERM', () => {
    const exit = (): void => {
      writeFileSync(sigtermMarker, '');
      process.exit(0);
    };
    if (sigtermExitDelayMs === undefined) {
      exit();
      return;
    }
    setTimeout(exit, sigtermExitDelayMs);
  });
}
const stdinEofMarker = spec.stdinEofMarker;
if (stdinEofMarker !== undefined || spec.ignoreStdinEof === true) {
  process.stdin.on('end', () => {
    if (stdinEofMarker !== undefined) writeFileSync(stdinEofMarker, '');
    if (spec.ignoreStdinEof === true) {
      setInterval(() => {}, 1_000);
      return;
    }
    process.exit(0);
  });
}
if (spec.exitBeforeConnect !== undefined) await exitWith(spec.exitBeforeConnect);

const mcp = new McpServer({ name: spec.name, version: '0.0.0' });
serveFakeMcpCatalog(mcp, {
  name: spec.name,
  catalog: spec,
  tools: () => spec.tools,
  afterReply: (tool) => {
    const exit = tool.exitAfterReply;
    if (exit !== undefined) setImmediate(() => void exitWith(exit));
  },
});
await mcp.connect(new StdioServerTransport());

const exitAfterConnect = spec.exitAfterConnect;
if (exitAfterConnect !== undefined) {
  const poll = setInterval(() => {
    if (!existsSync(exitAfterConnect.whenFile)) return;
    clearInterval(poll);
    void exitWith(exitAfterConnect);
  }, 10);
}

const closeStdoutAfterConnect = spec.closeStdoutAfterConnect;
if (closeStdoutAfterConnect !== undefined) {
  const poll = setInterval(() => {
    if (!existsSync(closeStdoutAfterConnect.whenFile)) return;
    clearInterval(poll);
    closeSync(1);
    setInterval(() => {}, 1_000);
  }, 10);
}

function exitWith(exit: FakeMcpExit): Promise<never> {
  return new Promise<never>(() => {
    void leaveChild(exit.leaveChildLog)
      .catch(() => null)
      .then(() => {
        const code = exit.code ?? 1;
        if (exit.stderr === undefined) process.exit(code);
        process.stderr.write(`${exit.stderr}\n`, () => process.exit(code));
        return code;
      });
  });
}

async function leaveChild(childLog: string | undefined): Promise<void> {
  if (childLog === undefined) return;
  const child = spawn(process.execPath, ['-e', `setTimeout(() => {}, ${LEFT_CHILD_LIFETIME_MS})`], { stdio: 'ignore' });
  await once(child, 'spawn');
  appendFileSync(childLog, `${JSON.stringify({ pid: child.pid })}\n`);
}
