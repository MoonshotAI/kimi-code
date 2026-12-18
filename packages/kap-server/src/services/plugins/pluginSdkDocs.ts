import {
  buildPluginAssetCsp,
  HOOK_EVENT_TYPES,
  PLUGIN_KV_MAX_BYTES,
  PLUGIN_UI_KIMI_PERMISSIONS,
  PLUGIN_UI_SETTING_TYPES,
  PluginManifestFileSchema,
  RUNTIME_JS_HOOK_TIMEOUT_MS,
  UI_PLUGINS_FLAG_ENV,
  UI_PLUGINS_FLAG_ID,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

export function generatePluginManifestJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(PluginManifestFileSchema, {
    target: 'draft-7',
    io: 'input',
    unrepresentable: 'any',
  }) as Record<string, unknown>;
  return {
    $schema: 'http://json-schema.org/draft-07/schema#',
    title: 'Kimi Code Plugin Manifest (kimi.plugin.json)',
    ...schema,
  };
}

export function generatePluginSdkMarkdown(serverVersion: string): string {
  const schema = generatePluginManifestJsonSchema();
  const topLevelProps = Object.keys(
    (schema['properties'] as Record<string, unknown> | undefined) ?? {},
  );
  const offlineCsp = buildPluginAssetCsp({});
  const onlineCsp = buildPluginAssetCsp({ network: ['https://app.example.com'] });
  const kvMb = Math.round(PLUGIN_KV_MAX_BYTES / (1024 * 1024));
  const hookTimeoutSec = Math.round(RUNTIME_JS_HOOK_TIMEOUT_MS / 1000);

  return [
    `# Kimi Code Extension SDK Reference (v${serverVersion})`,
    '',
    'This reference is dynamically generated from the live Zod manifest and bridge contract of the running Kimi Code server.',
    '',
    '## 1. Feature Gate & Schema Endpoint',
    '',
    `- Experimental flag: \`${UI_PLUGINS_FLAG_ID}\` (env: \`${UI_PLUGINS_FLAG_ENV}\`, config: \`[experimental.cli].${UI_PLUGINS_FLAG_ID} = true\` and \`[experimental.desktop].${UI_PLUGINS_FLAG_ID} = true\`)`,
    '- Live JSON Schema: `GET /api/v1/plugins/schema.json`',
    '- Live SDK Markdown: `GET /api/v1/plugins/sdk.md`',
    '',
    '## 2. Manifest (`kimi.plugin.json`)',
    '',
    `Supported top-level manifest properties: ${topLevelProps.map((p) => `\`${p}\``).join(', ')}.`,
    '',
    '```json',
    JSON.stringify(
      {
        name: 'acme-board',
        version: '0.1.0',
        description: 'Example UI extension',
        mcpServers: {},
        ui: {
          main: './dist/index.js',
          permissions: {
            network: ['https://app.example.com'],
            clipboard: false,
            downloads: false,
            media: false,
            openExternal: true,
            kimi: ['ui:page', 'ui:panel', 'ui:session-card', 'session:read', 'tools:register'],
          },
          settings: [
            {
              key: 'endpoint',
              title: 'Service URL',
              type: 'string',
              default: 'https://app.example.com',
            },
            {
              key: 'apiKey',
              title: 'API Key',
              type: 'secret',
            },
          ],
        },
      },
      null,
      2,
    ),
    '```',
    '',
    '### Declared `ui.permissions.kimi` Identifiers',
    '',
    ...PLUGIN_UI_KIMI_PERMISSIONS.map((perm) => `- \`${perm}\``),
    '',
    '### Declared `ui.settings[].type` Values',
    '',
    ...PLUGIN_UI_SETTING_TYPES.map((t) => `- \`${t}\``),
    '',
    '### Content Security Policy (Dynamic per Plugin)',
    '',
    `- Default offline CSP: \`${offlineCsp}\``,
    `- Example with \`https://app.example.com\` granted: \`${onlineCsp}\``,
    '',
    '## 3. Sandbox Entry (`activate(kimi)`)',
    '',
    '`ui.main` is loaded inside `<iframe sandbox="allow-scripts">` via `/api/v1/plugin-assets/{asset_token}/_runtime/host.html` and `/api/v1/plugin-assets/{asset_token}/_runtime/bridge.js` (`Cache-Control: no-cache` + SHA-256 `ETag`).',
    '',
    '### Tier 0 (No Extra Permission Required)',
    '',
    '- `kimi.env`: `{ pluginId, version, theme, locale, onChange(cb): () => void }`',
    `- \`kimi.storage\`: \`get(key)\`, \`set(key, value)\`, \`delete(key)\`, \`listKeys()\` (isolated \`ext:<pluginId>\` namespace, ${kvMb} MB quota)`,
    '- `kimi.settings`: `get()`, `set(key, value)`, `onChange(cb)` (decrypted `secret` values delivered only to the owning enabled plugin)',
    '- `kimi.runtime`: `onDeepLink(cb)`, `openExternal(url)` (`openExternal` requires `permissions.openExternal === true`)',
    '- `kimi.mcp`: `callTool(serverName, toolName, args?)` (strictly isolated to MCP servers declared in this plugin\'s own `mcpServers`; `process:node` stdio servers automatically receive `KIMI_PLUGIN_DATA_DIR`)',
    '- `kimi.net`: `fetch(url, init?)` (proxies HTTP/HTTPS requests strictly against granted `permissions.network` origins without sandbox `Origin: null` CORS failures; `globalThis.fetch` inside `host.html` also falls back to `kimi.net.fetch` on CORS `TypeError`)',
    '',
    '### UI Containers (`ui:page`, `ui:panel`, `ui:session-card`)',
    '',
    '- `kimi.ui.registerPage({ id, title, icon?, url?, html?, mount?, render? }): { dispose(): void }`',
    '- `kimi.ui.registerPanel({ id, title, icon?, expandable?, url?, html?, mount?, render? }): { dispose(): void }`',
    '- `kimi.ui.registerSessionCard({ id, title, order? }): { update(data), dispose() }`',
    '- `kimi.ui.openPage(id): Promise<void>`',
    '- `kimi.ui.openPanel(id): Promise<void>`',
    '',
    '### Session & Remote KAP Sources (`session:read`, `session:write`, `session:source`)',
    '',
    '- `kimi.session.getCurrent()`, `kimi.session.get(sessionId)`, `kimi.session.listTurns(opts?)`, `kimi.session.onEvent(cb)`',
    '- `kimi.session.sendPrompt({ text, sessionId? })`, `kimi.session.fillDraft({ text, mode? })`, `kimi.session.steer({ text, sessionId? })`, `kimi.session.cancel(opts?)`',
    '- `kimi.sessions.registerKapSource({ id, name?, baseUrl, token?, getToken? }): { dispose(): void }`',
    '',
    '### Workspace (`workspace:read`, `workspace:write`, `workspace:all`)',
    '',
    '- `kimi.workspace.getCurrent()`, `kimi.workspace.listWorkspaces()`, `kimi.workspace.listSessions(opts?)`, `kimi.workspace.readFile({ path, workspaceId? })`',
    '- `kimi.workspace.createSession(input)`, `kimi.workspace.activateSession(sessionId)`, `kimi.workspace.removeWorktree({ sessionId })`',
    '',
    '### Dynamic Tools, Hooks, Commands & Mentions (`tools:register`, `hooks:register`, `commands:register`, `mention:register`)',
    '',
    '- `kimi.tools.register({ name, overwrite?, description, parameters, present?, execute(args, { sessionId, agentId }) }): { dispose(): void }` (`overwrite: true` only replaces tools owned by the same plugin, never built-in tools)',
    `- \`kimi.hooks.on(event, matcherOrFn, maybeFn?): () => void\` (${hookTimeoutSec}s fail-open timeout; \`updatedInput\` never bypasses host tool permission approval)`,
    `  Supported hook events (${HOOK_EVENT_TYPES.length}): ${HOOK_EVENT_TYPES.map((ev) => `\`${ev}\``).join(', ')}`,
    '- `kimi.commands.register({ name, description, run(argsText) }): { dispose(): void }`',
    '- `kimi.composer.registerMentionSource({ id, title, search(query), resolveContext(id) }): { dispose(): void }`',
    '',
    '### Whitelisted Embedded Frame Helper',
    '',
    '- `connectKimiHost(options?)`: exported from `_runtime/bridge.js` for whitelisted `permissions.network` embedded frames over `MessageChannel`.',
    '',
  ].join('\n');
}
