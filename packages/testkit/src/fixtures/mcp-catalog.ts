import { appendFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export type FakeMcpText =
  | string
  | { readonly argument: string }
  | { readonly envNamedBy: string }
  | { readonly asciiBytes: number }
  | { readonly cwd: true }
  | { readonly clientName: true };

export interface FakeMcpReply {
  readonly text?: FakeMcpText;
  readonly content?: CallToolResult['content'];
  readonly structuredContent?: Readonly<Record<string, unknown>>;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly isError?: boolean;
}

export interface FakeMcpTool {
  readonly name: string;
  readonly description?: string;
  readonly annotations?: { readonly readOnlyHint?: boolean };
  readonly inputSchema?: Readonly<Record<string, unknown>>;
  readonly reply?: string | FakeMcpReply;
  readonly delayMs?: number;
}

export interface FakeMcpCatalog<Tool extends FakeMcpTool = FakeMcpTool> {
  readonly tools: readonly Tool[];
  readonly callLog?: string;
  readonly hangListTools?: boolean;
  readonly toolsPerPage?: number;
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
  mcp.server.setRequestHandler(ListToolsRequestSchema, (request) => {
    if (served.catalog.hangListTools === true) return new Promise<never>(() => {});
    const tools = served.tools();
    const start = pageStart(request.params?.cursor);
    const end = start + (served.catalog.toolsPerPage ?? tools.length);
    return {
      tools: tools.slice(start, end).map((tool) => ({
        name: tool.name,
        description: tool.description,
        annotations: tool.annotations,
        inputSchema: { type: 'object' as const, properties: {}, ...tool.inputSchema },
      })),
      ...(end < tools.length ? { nextCursor: `from-${end}` } : {}),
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
    const result = resultOf(tool, args, mcp);
    served.afterReply?.(tool);
    return result;
  });
}

function pageStart(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  const start = /^from-(\d+)$/.exec(cursor)?.[1];
  if (start === undefined) throw new McpError(ErrorCode.InvalidParams, `Unknown cursor ${cursor}`);
  return Number(start);
}

function resultOf(tool: FakeMcpTool, args: Readonly<Record<string, unknown>>, mcp: McpServer): CallToolResult {
  const reply: FakeMcpReply = typeof tool.reply === 'object' ? tool.reply : { text: tool.reply ?? `${tool.name} done` };
  return {
    ...(reply.text === undefined && reply.content === undefined ? {} : { content: [...(reply.text === undefined ? [] : [{ type: 'text', text: textOf(reply.text, args, mcp) }]), ...(reply.content ?? [])] }),
    ...(reply.structuredContent === undefined ? {} : { structuredContent: { ...reply.structuredContent } }),
    ...(reply.meta === undefined ? {} : { _meta: { ...reply.meta } }),
    ...(reply.isError === true ? { isError: true } : {}),
  } as CallToolResult;
}

function textOf(text: FakeMcpText, args: Readonly<Record<string, unknown>>, mcp: McpServer): string {
  if (typeof text === 'string') return text;
  if ('argument' in text) return stringArgument(args, text.argument);
  if ('envNamedBy' in text) return process.env[stringArgument(args, text.envNamedBy)] ?? '';
  if ('asciiBytes' in text) return 'a'.repeat(text.asciiBytes);
  if ('cwd' in text) return process.cwd();
  return mcp.server.getClientVersion()?.name ?? '';
}

function stringArgument(args: Readonly<Record<string, unknown>>, name: string): string {
  const value = args[name];
  if (value === undefined) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}
