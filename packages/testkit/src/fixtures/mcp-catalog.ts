import { appendFileSync } from 'node:fs';
import { realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, parse, relative, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export type FakeMcpText =
  | string
  | { readonly argument: string }
  | { readonly envNamedBy: string }
  | { readonly cwd: true }
  | { readonly clientName: true };

export interface FakeMcpOutputFile {
  readonly pathArgument: readonly string[];
  readonly allowedRoot: string;
  readonly content: string;
  readonly encoding?: 'utf8' | 'base64';
  readonly suffix?: string;
}

export interface FakeMcpReply {
  readonly text?: FakeMcpText;
  readonly structuredContent?: Readonly<Record<string, unknown>>;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly isError?: boolean;
  readonly files?: readonly FakeMcpOutputFile[];
}

export interface FakeMcpTool {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  readonly reply?: string | FakeMcpReply;
  readonly delayMs?: number;
}

export interface FakeMcpCatalog<Tool extends FakeMcpTool = FakeMcpTool> {
  readonly tools: readonly Tool[];
  readonly callLog?: string;
  readonly hangListTools?: boolean;
}

export interface McpCall {
  readonly server: string;
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

export interface ServedCatalog<Tool extends FakeMcpTool> {
  readonly name: string;
  readonly catalog: Omit<FakeMcpCatalog<Tool>, 'tools'>;
  tools(): readonly Tool[];
  afterReply?(tool: Tool): void;
}

export const FAKE_MCP_CAPABILITIES = { tools: { listChanged: true } } as const;

export function serveFakeMcpCatalog<Tool extends FakeMcpTool>(mcp: McpServer, served: ServedCatalog<Tool>): void {
  mcp.server.registerCapabilities(FAKE_MCP_CAPABILITIES);
  mcp.server.setRequestHandler(ListToolsRequestSchema, () => {
    if (served.catalog.hangListTools === true) return new Promise<never>(() => {});
    return {
      tools: served.tools().map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: { type: 'object' as const, properties: {}, ...tool.inputSchema },
      })),
    };
  });
  mcp.server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = request.params.arguments ?? {};
    if (served.catalog.callLog !== undefined) {
      const call: McpCall = { server: served.name, tool: name, arguments: args };
      appendFileSync(served.catalog.callLog, `${JSON.stringify(call)}\n`);
    }
    const tool = served.tools().find((candidate) => candidate.name === name);
    if (tool === undefined) return { isError: true, content: [{ type: 'text' as const, text: `The fake MCP server ${served.name} has no tool ${name}` }] };
    if (tool.delayMs !== undefined) await sleep(tool.delayMs);
    const reply: FakeMcpReply = typeof tool.reply === 'object' ? tool.reply : { text: tool.reply ?? `${tool.name} done` };
    try {
      for (const file of reply.files ?? []) await writeOutputFile(file, args);
    } catch (error) {
      return { isError: true, content: [{ type: 'text' as const, text: `Fake MCP file output failed: ${String(error)}` }] };
    }
    const result = resultOf(reply, args, mcp);
    served.afterReply?.(tool);
    return result;
  });
}

function resultOf(reply: FakeMcpReply, args: Readonly<Record<string, unknown>>, mcp: McpServer): CallToolResult {
  return {
    ...(reply.text === undefined ? {} : { content: [{ type: 'text', text: textOf(reply.text, args, mcp) }] }),
    ...(reply.structuredContent === undefined ? {} : { structuredContent: { ...reply.structuredContent } }),
    ...(reply.meta === undefined ? {} : { _meta: { ...reply.meta } }),
    ...(reply.isError === true ? { isError: true } : {}),
  } as CallToolResult;
}

async function writeOutputFile(file: FakeMcpOutputFile, args: Readonly<Record<string, unknown>>): Promise<void> {
  let destination: unknown = args;
  for (const key of file.pathArgument) {
    if (typeof destination !== 'object' || destination === null || !Object.hasOwn(destination, key)) {
      throw new Error(`Missing path argument ${file.pathArgument.join('.')}`);
    }
    destination = (destination as Record<string, unknown>)[key];
  }
  if (typeof destination !== 'string' || !isAbsolute(destination) || !isAbsolute(file.allowedRoot)) {
    throw new Error('The destination and allowed root must be absolute paths');
  }
  const { dir, name, ext, base } = parse(destination);
  const suffix = file.suffix ?? '';
  if (base === '' || base === '.' || base === '..' || (sep === '\\' && base.includes(':')) || /[/\\:]/.test(suffix) || suffix.includes('\0')) {
    throw new Error('Invalid destination filename or suffix');
  }
  const [root, parent] = await Promise.all([realpath(file.allowedRoot), realpath(dir)]);
  const fromRoot = relative(root, parent);
  if (fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    throw new Error('Destination parent is outside the allowed root');
  }
  await writeFile(join(parent, `${name}${suffix}${ext}`), file.content, { encoding: file.encoding ?? 'utf8', flag: 'wx' });
}

function textOf(text: FakeMcpText, args: Readonly<Record<string, unknown>>, mcp: McpServer): string {
  if (typeof text === 'string') return text;
  if ('argument' in text) return stringArgument(args, text.argument);
  if ('envNamedBy' in text) return process.env[stringArgument(args, text.envNamedBy)] ?? '';
  if ('cwd' in text) return process.cwd();
  return mcp.server.getClientVersion()?.name ?? '';
}

function stringArgument(args: Readonly<Record<string, unknown>>, name: string): string {
  const value = args[name];
  if (value === undefined) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}
