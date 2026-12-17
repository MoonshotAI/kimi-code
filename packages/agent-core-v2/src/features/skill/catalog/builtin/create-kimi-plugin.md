---
name: create-kimi-plugin
description: Scaffold, build, and install a Kimi Code UI extension plugin (kimi.plugin.json + activate(kimi) ES module + optional Node/SQLite MCP backend). Use when the user asks to create, scaffold, customize, or update a Kimi Code plugin or UI extension.
---

# Create Kimi Code Plugin (create-kimi-plugin)

Follow this workflow to create or update a Kimi Code UI extension (`kimi.plugin.json` + `ui.main` ES module) that matches the running version of Kimi Code.

## 1. Fetch the Live Contract from the Running Kimi Code Server

Always read the contract served by the local running Kimi Code server before writing plugin code so every permission identifier, manifest field, and `kimi.*` API signature matches the user's installed version.

Locate the active server port and bearer token under `${KIMI_CODE_HOME:-$HOME/.kimi-code}/server/` and fetch `/api/v1/plugins/sdk.md` and `/api/v1/plugins/schema.json` via Bash:

```bash
KIMI_HOME="${KIMI_CODE_HOME:-$HOME/.kimi-code}"
TOKEN="$(cat "$KIMI_HOME/server/server.token")"
PORT="$(node -e '
  const fs = require("node:fs");
  const path = require("node:path");
  const dir = path.join(process.argv[1], "server", "instances");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  const instances = files.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
  instances.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  if (!instances[0]) process.exit(1);
  process.stdout.write(String(instances[0].port));
' "$KIMI_HOME")"
curl -fsSL -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:${PORT}/api/v1/plugins/sdk.md"
curl -fsSL -H "Authorization: Bearer $TOKEN" "http://127.0.0.1:${PORT}/api/v1/plugins/schema.json"
```

If no server is currently running, start `kimi web` in the background or validate directly against the schema once started.

## 2. Security and Authoring Rules

- Never hardcode API keys, personal tokens, or `server.token` in plugin source files or archives. Declare secrets in `ui.settings` with `"type": "secret"` (for example `{ "key": "apiKey", "title": "API Key", "type": "secret" }`) and read them at runtime via `await kimi.settings.get()`.
- Request the minimum permissions needed under `ui.permissions.kimi` and `ui.permissions.network`.
- Network origins in `ui.permissions.network` must be `https://` origins (such as `https://app.example.com` or `https://api.example.test`) or `http://localhost` / `http://127.0.0.1` origins without path, query, or hash. Without `network`, the plugin runs offline (`connect-src 'self'`).
- `ui.main` must be a relative `.js` or `.mjs` path starting with `./` inside the plugin root (for example `"./dist/index.js"`).
- Write zero comments in `.js`, `.mjs`, `.ts`, and `.tsx` files when scaffolding inside workspaces that enforce comment-free code style.

## 3. Minimal Scaffold (`kimi.plugin.json` + `dist/index.js`)

Create a dedicated plugin directory outside or inside the user's requested target path:

```
acme-board/
├── kimi.plugin.json
└── dist/
    └── index.js
```

Example `kimi.plugin.json`:

```json
{
  "name": "acme-board",
  "version": "0.1.0",
  "description": "Board panel and session status card",
  "ui": {
    "main": "./dist/index.js",
    "permissions": {
      "network": ["https://api.example.test"],
      "openExternal": true,
      "kimi": [
        "ui:panel",
        "ui:session-card",
        "session:read",
        "tools:register"
      ]
    },
    "settings": [
      {
        "key": "endpoint",
        "title": "Service URL",
        "type": "string",
        "default": "https://api.example.test"
      },
      {
        "key": "apiKey",
        "title": "API Key",
        "type": "secret"
      }
    ]
  }
}
```

Example `dist/index.js`:

```js
export async function activate(kimi) {
  const card = kimi.ui.registerSessionCard({
    id: 'status',
    title: 'Board Status',
    order: 10,
  });

  const refreshCard = async () => {
    const current = await kimi.session.getCurrent();
    const savedCount = (await kimi.storage.get('noteCount')) ?? 0;
    card.update({
      badge: current ? current.activity : 'idle',
      tone: 'info',
      rows: [
        { label: 'Plugin', value: `${kimi.env.pluginId}@${kimi.env.version}` },
        { label: 'Saved notes', value: String(savedCount) },
      ],
      actions: [
        {
          id: 'open-panel',
          label: 'Open Board',
          onClick: () => {
            void kimi.ui.openPanel('board');
          },
        },
      ],
    });
  };

  kimi.ui.registerPanel({
    id: 'board',
    title: 'Acme Board',
    expandable: true,
    mount(container) {
      const root = document.createElement('div');
      root.style.padding = '16px';
      const heading = document.createElement('h3');
      heading.textContent = 'Acme Board';
      const button = document.createElement('button');
      button.textContent = 'Add Note';
      button.addEventListener('click', async () => {
        const next = ((await kimi.storage.get('noteCount')) ?? 0) + 1;
        await kimi.storage.set('noteCount', next);
        await refreshCard();
      });
      root.append(heading, button);
      container.replaceChildren(root);
      return () => {
        container.replaceChildren();
      };
    },
  });

  kimi.tools.register({
    name: 'acme_board_summary',
    overwrite: true,
    description: 'Read the current Acme Board note counter.',
    parameters: {
      type: 'object',
      properties: {},
    },
    async execute(_args, ctx) {
      const count = (await kimi.storage.get('noteCount')) ?? 0;
      return `Session ${ctx.sessionId} (${ctx.agentId}) has ${count} notes.`;
    },
  });

  await refreshCard();
}
```

## 4. Optional Local Node + SQLite MCP Backend (`process:node`)

When a plugin needs local SQLite storage or Node.js APIs:

1. Add `"process:node"` to `ui.permissions.kimi`.
2. Declare a stdio server under `mcpServers` with `"command": "node"` and `"args": ["./server/mcp.mjs"]`.
3. Inside `server/mcp.mjs`, use `process.env.KIMI_PLUGIN_DATA_DIR` (created automatically with `0700` permissions) and `import { DatabaseSync } from 'node:sqlite'`.
4. Call the plugin's own MCP tools from the UI via `await kimi.mcp.callTool(serverName, toolName, args)`.

## 5. Enable `ui_plugins` and Install or Reinstall Locally

1. Ensure the `ui_plugins` experimental flag is enabled (`[experimental.cli]` and/or `[experimental.desktop]` `ui_plugins = true` in `config.toml`, or toggle **UI extensions** in Settings > Experimental).
2. Install or reinstall from the plugin's **absolute** directory path via the server API (or Extensions page):

```bash
curl -fsSL -X POST \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"source":"/absolute/path/to/acme-board"}' \
  "http://127.0.0.1:${PORT}/api/v1/plugins"
```

Re-running `POST /api/v1/plugins` with the same `"source"` directory updates the managed copy and immediately serves fresh assets via `Cache-Control: no-cache` + SHA-256 `ETag`. If a manifest upgrade adds new permissions, approve the pending permissions in Extensions governance or via `PUT /api/v1/plugins/{plugin_id}/governance` with `{"approve_permissions": true}`.
