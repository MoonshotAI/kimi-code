import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { pathToFileURL } from 'node:url';

import { MCP_MODULE_RUNNER_SCRIPT } from './mcpModuleRunnerScript';

export interface PluginMcpRunnerIo {
  readonly stdin?: NodeJS.ReadableStream;
  readonly stdout?: NodeJS.WritableStream;
}

export const KIMI_PLUGIN_MCP_MODULE_ENV = 'KIMI_PLUGIN_MCP_MODULE';
export const KIMI_PLUGIN_MCP_MODULE_ENTRY_ENV = 'KIMI_PLUGIN_MCP_MODULE_ENTRY';
export const KIMI_PLUGIN_MCP_RUNNER_STANDALONE_ENV = 'KIMI_PLUGIN_MCP_RUNNER_STANDALONE';

export function resolvePluginMcpRunnerScriptPath(kimiHomeDir: string): string {
  return path.join(kimiHomeDir, 'plugin-data', '_runtime', 'mcp-module-runner.mjs');
}

export function ensurePluginMcpRunnerScriptSync(kimiHomeDir: string): string {
  const runnerPath = resolvePluginMcpRunnerScriptPath(kimiHomeDir);
  try {
    if (existsSync(runnerPath) && readFileSync(runnerPath, 'utf8') === MCP_MODULE_RUNNER_SCRIPT) {
      return runnerPath;
    }
    const parentDir = path.join(kimiHomeDir, 'plugin-data');
    const runtimeDir = path.dirname(runnerPath);
    mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') {
      chmodSync(parentDir, 0o700);
      chmodSync(runtimeDir, 0o700);
    }
    const tmpPath = `${runnerPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    try {
      writeFileSync(tmpPath, MCP_MODULE_RUNNER_SCRIPT, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmpPath, runnerPath);
    } catch {
      try {
        rmSync(tmpPath, { force: true });
      } catch {}
      if (!existsSync(runnerPath)) {
        writeFileSync(runnerPath, MCP_MODULE_RUNNER_SCRIPT, { encoding: 'utf8', mode: 0o600 });
      }
    }
  } catch {}
  return runnerPath;
}

type ToolHandlerFn = (
  args: Record<string, unknown>,
  context: Record<string, unknown>,
  extra: { readonly _meta: Record<string, unknown> | undefined; readonly signal: AbortSignal },
) => unknown;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeToolResult(out: unknown): Record<string, unknown> {
  if (isRecord(out) && Array.isArray(out['content'])) {
    return {
      ...out,
      content: out['content'],
      ...(typeof out['isError'] === 'boolean' ? { isError: out['isError'] } : {}),
    };
  }
  if (typeof out === 'string') {
    return { content: [{ type: 'text', text: out }] };
  }
  if (out === undefined) {
    return { content: [{ type: 'text', text: 'null' }] };
  }
  const serialized = JSON.stringify(out);
  return { content: [{ type: 'text', text: serialized ?? 'null' }] };
}

export async function runPluginMcpModuleServer(
  modulePath: string,
  io?: PluginMcpRunnerIo,
): Promise<void> {
  const input = io?.stdin ?? process.stdin;
  const output = io?.stdout ?? process.stdout;
  const writeRaw = output.write.bind(output) as (chunk: string) => boolean;
  if (io === undefined) {
    process.stdout.write = process.stderr.write.bind(process.stderr);
  }

  const loaded: unknown = await import(pathToFileURL(modulePath).href);
  const loadedObj = isRecord(loaded) ? loaded : {};
  const rootExport = isRecord(loadedObj['default']) ? loadedObj['default'] : loadedObj;
  const rawTools = isRecord(rootExport['tools']) ? rootExport['tools'] : {};
  const serverName =
    typeof rootExport['name'] === 'string' && rootExport['name'].trim().length > 0
      ? rootExport['name'].trim()
      : 'kimi-plugin-mcp-module';
  const serverVersion =
    typeof rootExport['version'] === 'string' && rootExport['version'].trim().length > 0
      ? rootExport['version'].trim()
      : '1.0.0';

  const toolDefinitions: Array<{
    readonly name: string;
    readonly description: string;
    readonly inputSchema: Record<string, unknown>;
  }> = [];
  const toolHandlers = new Map<string, ToolHandlerFn>();

  for (const [toolName, rawSpec] of Object.entries(rawTools)) {
    if (!isRecord(rawSpec)) continue;
    const candidate =
      typeof rawSpec['handler'] === 'function'
        ? rawSpec['handler']
        : typeof rawSpec['execute'] === 'function'
          ? rawSpec['execute']
          : undefined;
    if (typeof candidate !== 'function') continue;
    const description = typeof rawSpec['description'] === 'string' ? rawSpec['description'] : '';
    const inputSchema = isRecord(rawSpec['inputSchema'])
      ? rawSpec['inputSchema']
      : isRecord(rawSpec['parameters'])
        ? rawSpec['parameters']
        : { type: 'object', properties: {} };
    toolDefinitions.push({ name: toolName, description, inputSchema });
    toolHandlers.set(toolName, candidate as ToolHandlerFn);
  }

  const inFlightControllers = new Map<string, AbortController>();
  const send = (payload: Record<string, unknown>): void => {
    writeRaw(`${JSON.stringify(payload)}\n`);
  };

  const requestKey = (value: unknown): string | undefined =>
    typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;

  const handleMessage = async (msg: unknown): Promise<void> => {
    if (!isRecord(msg)) return;
    const hasId = Object.hasOwn(msg, 'id') && msg['id'] !== undefined;
    const method = typeof msg['method'] === 'string' ? msg['method'] : '';
    const params = isRecord(msg['params']) ? msg['params'] : {};

    if (!hasId) {
      if (method === 'notifications/cancelled') {
        const cancelledKey = requestKey(params['requestId']);
        if (cancelledKey !== undefined) {
          inFlightControllers.get(cancelledKey)?.abort();
        }
      }
      return;
    }

    const id = msg['id'];
    switch (method) {
      case 'initialize': {
        const protocolVersion =
          typeof params['protocolVersion'] === 'string' && params['protocolVersion'].length > 0
            ? params['protocolVersion']
            : '2024-11-05';
        send({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: serverName, version: serverVersion },
          },
        });
        return;
      }
      case 'ping': {
        send({ jsonrpc: '2.0', id, result: {} });
        return;
      }
      case 'tools/list': {
        send({ jsonrpc: '2.0', id, result: { tools: toolDefinitions } });
        return;
      }
      case 'tools/call': {
        const toolName = typeof params['name'] === 'string' ? params['name'] : '';
        const handler = toolHandlers.get(toolName);
        if (handler === undefined) {
          send({
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: `Unknown tool: ${toolName}` },
          });
          return;
        }
        const toolArgs = isRecord(params['arguments']) ? params['arguments'] : {};
        const rawMeta = isRecord(params['_meta']) ? params['_meta'] : undefined;
        const kimiContext =
          rawMeta !== undefined && isRecord(rawMeta['kimi']) ? { ...rawMeta['kimi'] } : {};
        const controller = new AbortController();
        const key = requestKey(id);
        if (key !== undefined) {
          inFlightControllers.set(key, controller);
        }
        try {
          const out = await handler(toolArgs, kimiContext, {
            _meta: rawMeta,
            signal: controller.signal,
          });
          send({ jsonrpc: '2.0', id, result: normalizeToolResult(out) });
        } catch (error) {
          send({
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                {
                  type: 'text',
                  text: error instanceof Error ? error.message : String(error),
                },
              ],
              isError: true,
            },
          });
        } finally {
          if (key !== undefined) {
            inFlightControllers.delete(key);
          }
        }
        return;
      }
      default: {
        send({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
      }
    }
  };

  await new Promise<void>((resolveRun) => {
    const decoder = new StringDecoder('utf8');
    let buffer = '';
    let pendingCount = 0;
    let ended = false;

    const maybeFinish = (): void => {
      if (ended && pendingCount === 0) {
        input.off('data', onData);
        input.off('end', onEnd);
        resolveRun();
      }
    };

    const processLine = (rawLine: string): void => {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (line.length === 0) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      pendingCount += 1;
      void handleMessage(parsed).finally(() => {
        pendingCount -= 1;
        maybeFinish();
      });
    };

    const drainLines = (): void => {
      for (;;) {
        const newlineIdx = buffer.indexOf('\n');
        if (newlineIdx === -1) break;
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        processLine(line);
      }
    };

    const onData = (chunk: Buffer | string): void => {
      buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
      drainLines();
    };

    const onEnd = (): void => {
      buffer += decoder.end();
      drainLines();
      if (buffer.length > 0) {
        const trailing = buffer;
        buffer = '';
        processLine(trailing);
      }
      ended = true;
      maybeFinish();
    };

    input.on('data', onData);
    input.on('end', onEnd);
    if (typeof input.resume === 'function') {
      input.resume();
    }
  });
}
