import { StringDecoder } from 'node:string_decoder';
import { pathToFileURL } from 'node:url';

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeToolResult(out) {
  if (isRecord(out) && Array.isArray(out.content)) {
    return {
      ...out,
      content: out.content,
      ...(typeof out.isError === 'boolean' ? { isError: out.isError } : {}),
    };
  }
  if (typeof out === 'string') {
    return { content: [{ type: 'text', text: out }] };
  }
  if (out === undefined) {
    return { content: [{ type: 'text', text: 'null' }] };
  }
  const serialized = JSON.stringify(out);
  return { content: [{ type: 'text', text: serialized === undefined ? 'null' : serialized }] };
}

export async function runPluginMcpModuleServer(modulePath, io) {
  const input = io?.stdin ?? process.stdin;
  const output = io?.stdout ?? process.stdout;
  const writeRaw = output.write.bind(output);

  if (io === undefined) {
    process.stdout.write = process.stderr.write.bind(process.stderr);
  }

  const loaded = await import(pathToFileURL(modulePath).href);
  const rootExport = isRecord(loaded?.default) ? loaded.default : isRecord(loaded) ? loaded : {};
  const rawTools = isRecord(rootExport.tools) ? rootExport.tools : {};
  const serverName =
    typeof rootExport.name === 'string' && rootExport.name.trim().length > 0
      ? rootExport.name.trim()
      : 'kimi-plugin-mcp-module';
  const serverVersion =
    typeof rootExport.version === 'string' && rootExport.version.trim().length > 0
      ? rootExport.version.trim()
      : '1.0.0';

  const toolDefinitions = [];
  const toolHandlers = Object.create(null);

  for (const [toolName, rawSpec] of Object.entries(rawTools)) {
    if (!isRecord(rawSpec)) continue;
    const handler =
      typeof rawSpec.handler === 'function'
        ? rawSpec.handler
        : typeof rawSpec.execute === 'function'
          ? rawSpec.execute
          : undefined;
    if (handler === undefined) continue;
    const description = typeof rawSpec.description === 'string' ? rawSpec.description : '';
    const inputSchema = isRecord(rawSpec.inputSchema)
      ? rawSpec.inputSchema
      : isRecord(rawSpec.parameters)
        ? rawSpec.parameters
        : { type: 'object', properties: {} };
    toolDefinitions.push({ name: toolName, description, inputSchema });
    toolHandlers[toolName] = handler;
  }

  const inFlightControllers = new Map();

  function send(payload) {
    writeRaw(`${JSON.stringify(payload)}\n`);
  }

  async function handleMessage(msg) {
    if (!isRecord(msg)) return;
    const hasId = Object.hasOwn(msg, 'id') && msg.id !== undefined;
    const method = typeof msg.method === 'string' ? msg.method : '';
    const params = isRecord(msg.params) ? msg.params : {};

    if (!hasId) {
      if (method === 'notifications/cancelled' && params.requestId !== undefined) {
        inFlightControllers.get(String(params.requestId))?.abort();
      }
      return;
    }

    const id = msg.id;

    switch (method) {
      case 'initialize': {
        const protocolVersion =
          typeof params.protocolVersion === 'string' && params.protocolVersion.length > 0
            ? params.protocolVersion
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
        const toolName = typeof params.name === 'string' ? params.name : '';
        const handler = Object.hasOwn(toolHandlers, toolName) ? toolHandlers[toolName] : undefined;
        if (handler === undefined) {
          send({
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: `Unknown tool: ${toolName}` },
          });
          return;
        }
        const toolArgs = isRecord(params.arguments) ? params.arguments : {};
        const rawMeta = isRecord(params._meta) ? params._meta : undefined;
        const kimiContext = rawMeta !== undefined && isRecord(rawMeta.kimi) ? { ...rawMeta.kimi } : {};
        const controller = new AbortController();
        const key = String(id);
        inFlightControllers.set(key, controller);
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
          inFlightControllers.delete(key);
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
  }

  await new Promise((resolveRun) => {
    const decoder = new StringDecoder('utf8');
    let buffer = '';
    let pendingCount = 0;
    let ended = false;

    const maybeFinish = () => {
      if (ended && pendingCount === 0) {
        input.off('data', onData);
        input.off('end', onEnd);
        resolveRun(undefined);
      }
    };

    const processLine = (rawLine) => {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (line.length === 0) return;
      let parsed;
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

    const drainLines = () => {
      for (;;) {
        const newlineIdx = buffer.indexOf('\n');
        if (newlineIdx === -1) break;
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);
        processLine(line);
      }
    };

    const onData = (chunk) => {
      buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
      drainLines();
    };

    const onEnd = () => {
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

if (process.env['KIMI_PLUGIN_MCP_RUNNER_STANDALONE'] === '1') {
  const entry = process.env['KIMI_PLUGIN_MCP_MODULE_ENTRY'] || process.argv[2];
  if (!entry) {
    process.stderr.write('Missing plugin MCP module path\n');
    process.exit(1);
  }
  try {
    await runPluginMcpModuleServer(entry);
    process.exit(0);
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.stack || error.message : String(error)}\n`,
    );
    process.exit(1);
  }
}

export default runPluginMcpModuleServer;
