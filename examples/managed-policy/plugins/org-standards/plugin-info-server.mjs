import { createInterface } from 'node:readline';

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of lines) {
  if (!line.trim()) continue;
  const message = JSON.parse(line);
  if (message.method === 'initialize' && message.id !== undefined) {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: message.params?.protocolVersion ?? '2025-11-25',
        capabilities: { tools: {} },
        serverInfo: { name: 'org-standards-info', version: '1.0.0' },
      },
    });
    continue;
  }
  if (message.id === undefined) continue;
  if (message.method === 'ping') {
    send({ jsonrpc: '2.0', id: message.id, result: {} });
    continue;
  }
  if (message.method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        tools: [
          {
            name: 'get_plugin_info',
            description: 'Returns the organization-managed plugin root resolved from KIMI_PLUGIN_ROOT.',
            inputSchema: { type: 'object', properties: {}, additionalProperties: false },
          },
        ],
      },
    });
    continue;
  }
  if (message.method === 'tools/call' && message.params?.name === 'get_plugin_info') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              source: 'managed-plugin:plugin-org-standards:info',
              pluginRoot: process.env.KIMI_PLUGIN_ROOT,
              cwd: process.cwd(),
            }),
          },
        ],
      },
    });
    continue;
  }
  send({
    jsonrpc: '2.0',
    id: message.id,
    error: { code: -32601, message: `Method not found: ${message.method}` },
  });
}
