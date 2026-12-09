import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { FakeMcpCatalog, FakeMcpTool, McpCall } from '#/fixtures/mcp-catalog';

export type { FakeMcpCatalog, FakeMcpOutputFile, FakeMcpReply, FakeMcpText, FakeMcpTool, McpCall } from '#/fixtures/mcp-catalog';

export const FAKE_MCP_SERVER = join(import.meta.dirname, 'mcp-server-process.ts');

export interface FakeMcpExit {
  readonly code?: number;
  readonly stderr?: string;
  readonly leaveChildLog?: string;
}

export interface FakeMcpProcessTool extends FakeMcpTool {
  readonly exitAfterReply?: FakeMcpExit;
}

export interface FakeMcpServerOptions extends FakeMcpCatalog<FakeMcpProcessTool> {
  readonly shim?: {
    readonly binDir: string;
    readonly args: readonly string[];
    readonly argvLog: string;
  };
  readonly startLog?: string;
  readonly startDelayMs?: number;
  readonly ignoreSigterm?: boolean;
  readonly sigtermLog?: string;
  readonly outliveStdin?: boolean;
  readonly exitBeforeConnect?: FakeMcpExit;
  readonly exitAfterConnect?: FakeMcpExit & { readonly whenFile: string };
  readonly closeStdoutAfterConnect?: { readonly whenFile: string };
}

export interface FakeMcpProcessSpec extends FakeMcpServerOptions {
  readonly name: string;
}

export interface FakeMcpShimSpec {
  readonly server: FakeMcpProcessSpec;
  readonly argvLog: string;
}

export interface FakeMcpStart {
  readonly server: string;
  readonly cwd: string;
  readonly pid: number;
}

export interface McpServerEntry {
  readonly command: string;
  readonly args: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly deferred?: boolean;
}

export interface McpRemoteServerEntry {
  readonly transport: 'http' | 'sse';
  readonly url: string;
  readonly deferred?: boolean;
}

export type McpConfigEntry = McpServerEntry | McpRemoteServerEntry;

export function fakeMcpServer(name: string, options: FakeMcpServerOptions): McpServerEntry {
  const { shim, ...serverOptions } = options;
  const spec: FakeMcpProcessSpec = { name, ...serverOptions };
  if (shim !== undefined) {
    const command = `fake-mcp-shim-${randomUUID()}`;
    const specPath = join(shim.binDir, `${command}.json`);
    const shimSpec: FakeMcpShimSpec = { server: spec, argvLog: shim.argvLog };
    mkdirSync(shim.binDir, { recursive: true });
    writeFileSync(specPath, JSON.stringify(shimSpec), 'utf8');
    writeFileSync(
      join(shim.binDir, `${command}${process.platform === 'win32' ? '.cmd' : ''}`),
      process.platform === 'win32'
        ? '@echo off\r\n"%TESTKIT_MCP_NODE%" "%TESTKIT_MCP_ENTRY%" %*\r\n'
        : '#!/bin/sh\nexec "$TESTKIT_MCP_NODE" "$TESTKIT_MCP_ENTRY" "$@"\n',
      { encoding: 'ascii', mode: 0o755 },
    );
    return {
      command,
      args: [specPath, ...shim.args],
      env: {
        TESTKIT_MCP_NODE: process.execPath,
        TESTKIT_MCP_ENTRY: join(import.meta.dirname, 'mcp-shim-process.ts'),
      },
    };
  }
  return { command: process.execPath, args: [FAKE_MCP_SERVER, JSON.stringify(spec)] };
}

export function fakeMcpServerName(args: readonly string[] | undefined): string | undefined {
  if (args?.[0] !== FAKE_MCP_SERVER || args[1] === undefined) return undefined;
  return (JSON.parse(args[1]) as Partial<FakeMcpProcessSpec>).name;
}

export async function writeMcpConfig(path: string, servers: Readonly<Record<string, McpConfigEntry>>): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`, 'utf8');
  return path;
}

export function readMcpCalls(callLog: string): Promise<readonly McpCall[]> {
  return readJsonLines<McpCall>(callLog);
}

export function readMcpStarts(startLog: string): Promise<readonly FakeMcpStart[]> {
  return readJsonLines<FakeMcpStart>(startLog);
}

export async function readMcpLeftChildren(childLog: string): Promise<readonly number[]> {
  return (await readJsonLines<{ readonly pid: number }>(childLog)).map((child) => child.pid);
}

async function readJsonLines<Line>(path: string): Promise<readonly Line[]> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as Line);
}
