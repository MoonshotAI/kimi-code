---
name: create-kimi-plugin
description: "Create or iteratively update a Kimi Code extension plugin using the flat top-level kimi.plugin.json (apiVersion 1 + main) + activate(ctx) ES module + native minimalist .kc-* UI (borderless hairline rows, restrained monochrome icons, and breadcrumb drill-down details) + unified mount(el) pages, panels, and sessionCards + background execution & local Node.js bridges (private top-level backend + ctx.backend.call, Agent-facing mcpServers + ctx.mcp.callTool, and top-level hooks). Use whenever the user asks to create, scaffold, customize, reload, or update a Kimi Code plugin or UI extension."
---

# Create & Update Kimi Code Extensions (`create-kimi-plugin`)

Use this guide to build a new Kimi Code extension from scratch (**Create**) or iterate on an existing extension (**Update**) against the flat top-level `kimi.plugin.json` contract (`apiVersion: 1` + `"main": "./dist/index.js"` + `export async function activate(ctx)`).

---

## 1. Workflow Branching: Create vs. Update

First check whether the target plugin directory already exists or is already installed (`kimi plugin list`).

### Branch A — Create a New Extension from Scratch
1. **Enable UI Extensions**: Ensure the `ui_plugins` experimental feature is turned on in **Settings > Experimental > UI Extensions** (or `ui_plugins = true` under `[experimental.desktop]` / `[experimental.cli]` in `config.toml`).
2. **Declare Flat Top-Level UI Slots & Minimal Permissions**: Declare static UI slots (`pages`, `panels`, `sessionCards`, `settings`) and `permissions` (`network`, `sandbox`, `scopes`) directly at the top level of `kimi.plugin.json` alongside `apiVersion: 1` and `main`. The host renders navigation icons, panel launchers, collapsible session card headers, and settings forms lazily without booting any `iframe` until needed, and generates the 360px install confirmation summary directly from UI slots + `permissions`.
3. **Author Minimalist Breathing UI & Runtime Logic**: Build the local entry module (`./dist/index.js`) using the pre-injected minimalist `.kc-*` primitives from `/_runtime/kimi-ui.css` and `export async function activate(ctx)`. Push all disposables into `ctx.subscriptions`.
4. **Install via CLI**: Run the idempotent CLI installer against the plugin directory (or HTTP(S) `.zip` URL / GitHub repository):
   ```bash
   kimi plugin install /path/to/kimi-code-team-board
   ```
   Then approve the 360px permission confirmation dialog in the Kimi Code client.

### Branch B — Update & Reload an Existing Extension
1. **Inspect `diagnostics.log` First (Never Search Host Source Code)**: Read `~/.kimi-code/plugin-data/<plugin-id>/diagnostics.log` (or call `plugin_read_diagnostics({ pluginId })` in Plugin Dev mode) together with the plugin's `kimi.plugin.json` and entry module. Keep existing `settings` keys, `ctx.storage` keys, and `ctx.fs` file paths stable unless migrating intentionally.
2. **In-Place Local Editing of Installed Plugins**:
   - When modifying an already-installed plugin (including plugins installed from `git`, `github`, `zip-url`, or the marketplace), edit files directly in `~/.kimi-code/plugins/managed/<plugin-id>/` and call `plugin_install_or_reload({ pluginId: "<plugin-id>" })` (omit `pluginDir`!).
   - Reloading by `pluginId` preserves `source: "git"` / Git metadata and keeps the original `installedContentHash` baseline so the host automatically marks `locallyModified: true` and warns the user before any future remote update overwrites local changes.
   - Pass `pluginDir` only when developing in a separate external local directory that should be installed as `source: "local-path"`.
3. **Zero-Version-Bump Instant Hot Reload**:
   - Hot reload refreshes `updatedAt`, increments the sandbox `bootNonce` (`?v=<bootNonce>`), disposes `ctx.subscriptions` in the old sandbox, bypasses module cache, refreshes sidebar/panel titles, and re-mounts any currently open page, split panel, or expanded session card in place within 0.2 seconds — no `version` bump is required for local UI or copy iterations.
   - All permissions are confirmed once at install time; if an update adds new `permissions`, the host shows a native container permission gate (**Review & allow permissions**) and requires incremental approval in the 360px permission dialog before booting new scopes (strictly Fail-Closed).
4. **Diagnostics Troubleshooting Decision Table (Do NOT Search Host Source Code)**:
   Never search, grep, or read Kimi Code host/client/server source code to diagnose extension issues. Every blocked call or error in `diagnostics.log` maps directly to one action:
   - `[permission-unapproved]`: The requested scope or sandbox capability is already declared in `kimi.plugin.json`, not yet approved (or disabled) by the user in plugin settings. **Action**: Ask the user to click **Review & allow permissions** in the extension container / **Settings > Plugins** (or run `plugin_install_or_reload({ pluginId, grantPermissions: true })` during local Plugin Dev testing). Do not rewrite already-declared scopes.
   - `[permission-undeclared]`: The extension called a `ctx.*` method whose required scope/sandbox permission is missing from `kimi.plugin.json`. **Action**: Add the missing scope to `permissions.scopes` (or `permissions.sandbox`) in `kimi.plugin.json`, run `plugin_validate`, then call `plugin_install_or_reload`.
   - `[network-blocked]`: Outbound `fetch` or external view URL targeted an origin missing from `permissions.network` (or not yet approved). **Action**: Add the exact HTTPS or localhost origin to `permissions.network` in `kimi.plugin.json`, run `plugin_validate`, then call `plugin_install_or_reload`.
   - `[runtime-error]` (and `[crash]` / `[timeout]`): Uncaught exception or rejected promise thrown by the plugin's own script (`dist/index.js`). **Action**: Fix the bug directly in the plugin's local JS/TS code using the logged message, run `plugin_validate`, then call `plugin_install_or_reload`.
5. **Operational Rule**: Always use `plugin_install_or_reload`, `kimi plugin install <dir|zipUrl>`, `ctx.plugins.install({ source })`, or the client **Reload** button. Never read internal server credential files or hand-craft raw loopback management HTTP requests with bearer tokens.

---

## 2. Flat Top-Level Manifest (`kimi.plugin.json`) & Two-Tier Trust

Place `kimi.plugin.json` at the root of the plugin directory. All UI slots and permissions sit flat at the top level alongside `skills`, `mcpServers`, `hooks`, static `commands` (`"./commands"`), and static `agents` (`"./agents"`):

```json
{
  "id": "kimi-code-team-board",
  "name": "Team Board",
  "version": "1.0.0",
  "apiVersion": 1,
  "description": "Minimalist sprint board, split inspector, and live session status card",
  "icon": "./icon.svg",
  "main": "./dist/index.js",
  "pages": [
    { "id": "overview", "title": "Team Board" }
  ],
  "panels": [
    { "id": "inspector", "title": "Task Inspector", "expandable": true, "keepAlive": false }
  ],
  "sessionCards": [
    { "id": "quota", "title": "Sprint Quota", "order": 10, "collapsed": false }
  ],
  "settings": [
    { "key": "endpoint", "title": "Service Endpoint", "type": "string", "default": "https://board.example.com" },
    { "key": "refreshSec", "title": "Refresh Interval (s)", "type": "number", "default": 30 },
    { "key": "compactView", "title": "Compact Rows", "type": "boolean", "default": false },
    {
      "key": "channel",
      "title": "Release Track",
      "type": "select",
      "default": "stable",
      "options": [
        { "label": "Stable", "value": "stable" },
        { "label": "Preview", "value": "preview" }
      ]
    },
    { "key": "apiKey", "title": "Access Token", "type": "secret" }
  ],
  "permissions": {
    "network": ["https://board.example.com/*"],
    "sandbox": ["clipboardWrite", "openExternal"],
    "scopes": [
      "session:read",
      "session:write",
      "workspace:read",
      "workspace:sessions",
      "tools:register",
      "commands:register",
      "mentions:register"
    ]
  }
}
```

### Manifest ID, Display Name & Topic Conventions (`kimi-code-plugin`)
1. **`"id"` (Unique Plugin Identifier)**: Recommend `kimi-code-<slug>` (lowercase kebab-case, such as `"kimi-code-sprint-board"`). Determines local install and data directories, protocol routes, and command/skill/tool namespaces.
2. **`"name"` (UI Display Name)**: Human-readable concise product or feature name (such as `"Sprint Board"`, supporting spaces and multiple languages). Omit redundant `"displayName"` in new manifests (the host silently remains backward-compatible with legacy `"displayName"` and legacy `"id"`-less manifests). `locales/<lang>.json` and `marketplace.json` entries also accept `"name"`.
3. **GitHub / GitLab Topics, Repositories & Version Tags**:
   - Primary repository topic: `kimi-code-plugin` (optional capability topics: `kimi-code-plugin-ui`, `kimi-code-plugin-mcp`, `kimi-code-plugin-skill`).
   - Repository layout: Ecosystem discovery relies on the `kimi-code-plugin` topic without requiring a special repository-name prefix. A standalone repository can match the plugin `"id"` directly (such as `github.com/acme/kimi-code-sprint-board` or `git.example.com/acme/kimi-code-sprint-board`), or plugins can live inside an existing repository or a monorepo's `plugins/<slug>/` subdirectories.
   - Release tags: `v<major>.<minor>.<patch>` (such as `v1.2.0`) for standalone repositories, or `<plugin-id>@<major>.<minor>.<patch>` for monorepos.

### Manifest Fields, Permission Scopes & Security Boundaries
- **`apiVersion`**: Positive integer (optional, defaults to `1`). If a plugin declares `apiVersion > 1`, the host blocks activation and prompts the user to upgrade Kimi Code.
- **`main`**: Local ES module entry path starting with `"./"` and ending with `.js` or `.mjs` (such as `"./dist/index.js"`). The host activates only local packaged `main` scripts.
- **`icon` (Top-Level, `pages[].icon`, `panels[].icon`, and `ctx.ui.registerPage` / `registerPanel`)**:
  - **Packaged relative image path (recommended)**: `"./icon.svg"` or `"./assets/icon.png"` inside the plugin directory (supports `.svg`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.ico`, `.avif`, file size `<= 256 KB`). Static manifest paths are validated against symlink traversal and encoded automatically as `data:<mime>;base64,...` Data URIs across Settings > Plugins, the 360px permission dialog, the left sidebar rail, and right split-panel tabs/launchers; runtime `ctx.ui.registerPage` / `registerPanel` `"./..."` paths resolve through the authenticated same-origin plugin asset route.
  - **Inline `data:image/...` Data URI**: Safe `data:image/(svg+xml|png|jpeg|jpg|gif|webp|avif|x-icon|vnd.microsoft.icon);base64,...` (or `;utf8,...`) string up to `256 KB`.
  - **Host built-in icon name**: Built-in monochrome glyph name such as `"plugin"`, `"blocks"`, `"database"`, `"layout-grid"`, `"kanban"`, `"globe"`, `"terminal"`, or `"sparkles"`.
  - **Automatic inheritance**: When `pages[].icon` or `panels[].icon` (or `registerPage` / `registerPanel` `icon`) is omitted, it inherits the plugin's top-level `icon` before falling back to `"plugin"`.
- **No Duplicate Top-Level Runtime Declarations**: Do **not** declare top-level `tools`, `mentions`, `chatRenderers`, `agentProfiles`, or object-array `commands` in `kimi.plugin.json`. Register runtime tools, slash commands, and `@` mentions in `activate(ctx)` via `permissions.scopes`. Top-level `commands` (`string | string[]`) is reserved exclusively for static Markdown command directories (`"./commands"`), and subagents are contributed exclusively via static `agents/*.md` files inside the plugin package.
- **Two-Tier Extension Trust**:
  - `trustLevel: "sandbox"` (automatic default for pure `main` / HTTP or SSE MCP extensions): Runs inside an isolated opaque-origin `<iframe sandbox="allow-scripts">` without `allow-same-origin` or `allow-popups` and with zero access to host tokens.
  - `trustLevel: "local-process"` (automatically assigned whenever top-level `"backend"`, `mcpServers` with `stdio` transport, or top-level `hooks` are declared): Authorizes the host backend to spawn those declared local child processes (never turns `dist/index.js` into a Node.js runtime) and requires explicit user checkbox confirmation before any local process spawns.

### Background & Local Node.js Execution Model (3 Tiers)

Kimi Code never executes plugin JavaScript directly inside the host `kap-server` main Node.js process. Choose the exact boundary that matches who calls the capability:
- **Expose external tools to the AI Agent**: Declare standard `mcpServers` (`command`/`args`/`env` or `url`) or register runtime sandbox tools with `ctx.tools.register`.
- **Call local Node.js / CLI / SQLite / host files privately from the plugin UI (zero LLM tool schema overhead)**: Declare top-level `"backend": "./backend/index.mjs"` (or `{ "entry": "./backend/index.mjs", "env": { ... } }`) and invoke `await ctx.backend.call(method, args, { signal?, timeoutMs? })`.

1. **Tier 1 — Pure Web Sandbox Persistent Background (`"main"` eager background wake-up, no Node.js APIs)**:
   - `"main": "./dist/index.js"` runs inside an isolated opaque-origin `<iframe sandbox="allow-scripts">` browser environment with the `ctx.*` SDK (`ctx.fs` is physically confined to `~/.kimi-code/plugin-data/<plugin-id>/`; there is **no** `node:fs`, `child_process`, or Node.js built-in module access in `dist/index.js`).
   - **Automatic background boot without opening UI**: As soon as a plugin declares `"activationEvents"` (`"onStartup"`, `"onSessionOpen"`, `"onToolCall"`, or `"onToolCall:<toolName>"`), or declares and the user approves **any** of `"tools:register"`, `"hooks:register"`, `"commands:register"`, `"mentions:register"`, or `"providers:register"` in `permissions.scopes` — or declares top-level `"marketplaces"` together with `"main"` and an approved `"plugins:manage"` scope — the client automatically boots the hidden background sandbox when that activation condition occurs and runs `activate(ctx)` — the user does **not** need to open any plugin page or panel first or register a dummy slash command.

2. **Tier 2A — Private Local Node.js Backend (Top-Level `"backend"` + `ctx.backend.call`, Never Exposed to LLM Tool Tables)**:
   - Declare `"backend"` at the top level of `kimi.plugin.json` as a relative `.js` / `.mjs` / `.cjs` module path inside the plugin root (no `..` traversal or out-of-root symlinks) or `{ "entry", "env"? }`:
     ```json
     "backend": "./backend/index.mjs"
     ```
     or
     ```json
     "backend": {
       "entry": "./backend/index.mjs",
       "env": { "CUSTOM_FLAG": "1" }
     }
     ```
   - Export plain async methods from `./backend/index.mjs` (`export default { async foo(args, ctx) {} }`, `export default { methods: { foo(args, ctx) {} } }`, or named `export async function foo(args, ctx) {}`; `then` and `_`-prefixed helpers are ignored — zero MCP `tools` / `inputSchema` boilerplate!):
     ```js
     export default {
       async compilePdf(args, ctx) {
         return {
           texFile: args.texFile,
           caller: ctx.caller,
           pluginId: ctx.pluginId,
           pluginRoot: ctx.pluginRoot,
           sessionId: ctx.sessionId ?? null,
           cwd: ctx.cwd ?? null,
           workspaceRoot: ctx.workspaceRoot ?? null
         };
       }
     };
     ```
   - Call from `dist/index.js`:
     ```js
     const res = await ctx.backend.call('compilePdf', { texFile: 'main.tex' }, { signal, timeoutMs });
     ```
   - **Host-managed pooled single process & `\n`-only NDJSON framing**: Kimi Code hosts `"backend"` using its built-in Node runtime (`KIMI_BUNDLED_NODE_PATH` / Electron `ELECTRON_RUN_AS_NODE=1` / native CLI `__plugin_run_node` / `process.execPath`, requiring zero `node` on the user's `PATH`), decodes UTF-8 strictly via `StringDecoder('utf8')` splitting only on `\n` (never `node:readline`, immune to `U+2028` / `U+2029` line-splitting), pools at most **1** child process per plugin (lazy-spawned on first call, multiplexed concurrently by request ID with `AbortSignal` cancellation and 120s default timeout, and recycled automatically on hot reload, disable, governance change, or uninstall), sets `cwd` to `KIMI_PLUGIN_ROOT`, pre-creates `KIMI_PLUGIN_DATA_DIR`, and injects `KIMI_CODE_HOME`, `KIMI_PLUGIN_ROOT`, `KIMI_PLUGIN_DATA_DIR`, `KIMI_CODE_BASE_URL`, `KIMI_CODE_OAUTH_HOST`, and `KIMI_MSH_*`.
   - **Anti-Pattern Strictly Forbidden**: **NEVER** instruct a developer or user to manually start a `127.0.0.1:<port>` / `localhost:<port>` local HTTP server and connect to it with `fetch()` just to call local Node.js from a UI plugin. Always declare top-level `"backend": "./backend/index.mjs"` and call `await ctx.backend.call(method, args)`.

   **Tier 2B — Agent-Facing Managed MCP Servers (`mcpServers` + `ctx.mcp.callTool`)**:
   - Declare standard `mcpServers` (`command`/`args`/`env` or `url`) when tools should be exposed to AI Agent sessions (and optionally invoked from the UI via `ctx.mcp.callTool('<serverName>', '<toolName>', args)`). Custom `stdio` MCP servers should split UTF-8 frames strictly on `\n` rather than `node:readline`.

3. **Tier 3 — Local Node.js Event Scripts (Top-Level `"hooks"`)**:
   - Declare top-level `"hooks"` in `kimi.plugin.json` (`[{ "event", "matcher"?, "command", "timeout"? }]`) so the backend spawns a local script per lifecycle or tool event (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`, etc.; `cwd` defaults to `KIMI_PLUGIN_ROOT` with `KIMI_CODE_HOME` and `KIMI_PLUGIN_ROOT` injected in `env`; `timeout` is `1`–`600` seconds, default `30`s; receives event JSON on `stdin`, exit code `0` allows or returns structured JSON on `stdout`, exit code `2` blocks with `stderr` as reason):
     ```json
     "hooks": [
       {
         "event": "SessionStart",
         "command": "node ./scripts/on-session-start.mjs",
         "timeout": 30
       }
     ]
     ```
   - **Top-level `"hooks"` vs. sandbox `ctx.hooks.on(...)`**:
     - Use **top-level `"hooks"`** (`trustLevel: "local-process"`, default `30`s / max `600`s timeout) when the hook needs local Node.js / OS filesystem or git inspection, or must run headlessly in CLI/TUI when no UI window is open.
     - Use **`ctx.hooks.on(event, matcher?, fn)`** (`trustLevel: "sandbox"`, `"hooks:register"` scope, strict `4s` / `4000ms` timeout) for fast in-memory JavaScript policy checks or hooks that interact with live UI sandbox state without requiring local-process approval.

- **Security Boundary (`trustLevel: "local-process"` Exact Meaning)**:
  - Declaring Tier 2 (`"backend"` or `stdio` `mcpServers`) or Tier 3 (top-level `"hooks"`) automatically sets `trustLevel: "local-process"`.
  - This flag **only** grants host permission to spawn those controlled local child processes; `"main": "./dist/index.js"` still runs strictly inside `<iframe sandbox="allow-scripts">` without Node.js globals and communicates with Tier 2 processes via `ctx.backend.call` or `ctx.mcp.callTool`.
  - On first enable/install, the user must explicitly check the confirmation box allowing the plugin to spawn local processes (`localProcessTrusted: true`) before any local `"backend"`, `stdio` MCP server, or top-level hook can start.
- **`permissions.network`**: Outbound HTTP(S) / WS(S) origin allowlist for `ctx.net.fetch` (or global `fetch`). Supports origins (`https://board.example.com` or `https://board.example.com/*`), multi-label HTTPS subdomain wildcards (`https://*.studio.example.com`), and `http://localhost:<port>` / `http://127.0.0.1:<port>`.
- **`permissions.sandbox`**: Subset of `"clipboardRead" | "clipboardWrite" | "downloads" | "media" | "openExternal"`.
- **`permissions.scopes`** (confirmed at install time; no runtime dynamic permission requests):
  - `"session:read"`: Read session metadata (including `modes`, `worktree`, `todos`, and main + subagent `pendingInteractions`), turns, pending interactions, and stream session events (`ctx.session.getCurrent / get / listTurns / onEvent / listInteractions`, including `todos.updated`, `modes.updated`, and `turn.start` with `{ turnId, userText }`).
  - `"session:write"`: Fill drafts, send or run prompts, steer, cancel, rename, generate titles, compact, or undo turns (`ctx.session.fillDraft / sendPrompt / runPrompt / steer / cancel / rename / generateTitle / compact / undo`).
  - `"session:interactions"`: View and respond to tool approvals and questions in sessions (`ctx.session.listInteractions / respondApproval / respondQuestion`). Declare it only for approval desks.
  - `"workspace:read"`: Read current project name, Git branch, pull request number, and session summaries (`ctx.workspace.getCurrent / listSessions`). **Never** grants background access to project source files; for single-file user imports, call `ctx.ui.pickFile({ accept? })`.
  - `"workspace:files"`: Read-only workspace file listing and UTF-8 text reading inside the open workspace or active session worktree (`ctx.workspace.listFiles / readText`), guarded by `realpath` boundary checks, sensitive-file guards (`.env`, private keys, credentials), and user deny rules.
  - `"workspace:git"`: Read-only structured Git status (`branch`, `headSha`, `entries: [{ path, status, staged }]`) inside the open workspace or active session worktree (`ctx.workspace.getGitStatus`).
  - `"workspace:sessions"`: Create visible or hidden background sessions (`ctx.workspace.createSession({ hidden?, model?, tools? })`), fork, archive, restore, or delete sessions (`ctx.session.fork`, `ctx.workspace.forkSession / archiveSession / restoreSession / deleteSession`), switch active sessions, or clean up merged clean worktrees (`ctx.workspace.removeMergedWorktree`).
  - `"workspace:all"`: List all workspaces and access non-active workspaces (`ctx.workspace.listWorkspaces`).
  - `"tools:register"`: Register runtime tools (`ctx.tools.register`) with dynamic `title(args)` presentation in the chat stream. Pass `disclosure: 'inline'` (default `'deferred'`) so tools registered before session start enter the first-turn inline tool baseline directly, callable without `select_tools` even on models without `dynamically_loaded_tools`.
  - `"hooks:register"`: Subscribe to lifecycle hooks (`ctx.hooks.on`, including `{ appendToolOutput }` on `PostToolUse`—appended after the full tool result without dropping content beyond the 2,000-character hook preview, subject to the engine's overall 50,000-character tool output cap—and bounded-await `{ additionalContext }` injection on `PostToolBatch`).
  - `"commands:register"`: Register runtime slash commands (`ctx.commands.register`).
  - `"mentions:register"`: Register `@` mention data sources (`ctx.composer.registerMention`).
  - `"providers:register"`: Register or update in-memory dynamic model providers (`await ctx.providers.register(input)` -> `{ dispose() }` and `await ctx.providers.unregister(providerId)`) without writing to `config.toml`; registered models appear in the native model selector as `${provider.id}/${model.id}` and disappear automatically on disable, reload, or uninstall. Cannot override built-in `'kimi'` or static `config.toml` providers. Supports three `transport` kinds plus per-effort wire model folding (`supportEfforts` + `effortWireModels`):
    - `transport: { kind: 'http', protocol: 'openai' | 'openai_responses' | 'anthropic' | 'google-genai', baseUrl, apiKey?, headers? }` — `baseUrl` (and any HTTP redirects) must match an approved origin in `permissions.network`.
    - `transport: { kind: 'acp', command, args?, cwd?, env?, scrubEnv? }` — runs turns through Kimi Code's built-in ACP v1 runner (streaming thinking/text/tool cards into `wire.jsonl`, bridging `session/request_permission` and `session/cancel`); requires approved `trustLevel: "local-process"` (`"backend"`, `stdio` `mcpServers`, `"hooks"`, or top-level `"trustLevel": "local-process"`).
    - `transport: { kind: 'backend', method, params? }` — streams turns directly through the plugin's declared top-level `"backend"` method `async method(turnReq, ctx, control)` (`turnReq` supplies `{ sessionId, turnId, providerId, modelId, wireModel, effort, cwd, workspaceRoot, permissionMode, resetSession, priorContextText, prompt, params }`, and `control` provides `{ signal, emit, requestApproval, requestQuestion }`); requires top-level `"backend"` and approved `trustLevel: "local-process"`.
    ```js
    const handle = await ctx.providers.register({
      id: 'custom-llm-gateway',
      name: 'Custom LLM Gateway',
      transport: {
        kind: 'acp',
        command: 'sample-acp-agent',
        args: ['--acp'],
        scrubEnv: ['SAMPLE_AGENT_*']
      },
      models: [
        {
          id: 'model-pro',
          name: 'Model Pro',
          maxContextSize: 1048576,
          capabilities: ['thinking', 'image_in'],
          supportEfforts: ['low', 'medium', 'high', 'xhigh'],
          defaultEffort: 'high',
          effortWireModels: {
            low: 'model-pro-low',
            medium: 'model-pro-medium',
            high: 'model-pro-high',
            xhigh: 'model-pro-xhigh'
          }
        }
      ]
    });
    ctx.subscriptions.push(handle);
    ```
  - `"plugins:manage"`: Query installed plugins, listen for changes, open details, reload, export sanitized `.zip` plugin packages, register custom marketplace tab views, or trigger guarded `.zip` / directory installation (`ctx.plugins`, `ctx.ui.registerMarketplacePage`).
- **`marketplaces`** (optional, requires `"plugins:manage"`): Add team plugin sources as top-level tabs inside **Extensions** (alongside **Marketplace** and **Installed**). Each item is `{ "id", "title", "url", "page"? }`; `url` is an `http://` or `https://` JSON index without credentials:

  ```json
  "marketplaces": [
    { "id": "team-catalog", "title": "Team Hub", "url": "https://catalog.example.com/marketplace.json" }
  ],
  "permissions": { "scopes": ["plugins:manage"] }
  ```

  The host fetches each index only while the plugin is enabled and the user has approved `"plugins:manage"`. The index is `{ "plugins": [...] }`, `{ "entries": [...] }`, or a top-level array; each item needs `id` (or legacy `name`), a remote install source (`zipUrl`, `installSource`, or `source`; `./relative.zip` paths resolve against the index URL), and optionally `name` (or `displayName`), `description`, `version`, `iconUrl`, `homepage`, `shareUrl`, and `locale.<tag>.name` (or `locale.<tag>.displayName`). Local paths, `file://`, UNC paths, and URLs with credentials are dropped. Keeping `url` lets **Extensions > Installed** automatically backfill remote icons, SemVer **Update** badges, and share links. By default, switching to the `<Team Hub>` top-level tab renders the native `PluginMarketplace` list; to progressively replace that tab's body with a custom sandbox UI (for batch updates, one-click local package contribution, or custom filters) without adding a duplicate left-rail icon or breaking older strict manifest parsers, call `ctx.ui.registerMarketplacePage('team-catalog', { mount(el) { ... } })` in `activate(ctx)` (or optionally bind `"page": "<pageId>"` on the marketplace entry, which hides `<pageId>` from the left sidebar rail). `plugin_validate` reports an error when `marketplaces` is declared without `"plugins:manage"`.
- **Secrets & Diagnostics**:
  - Declare `"type": "secret"` in top-level `settings`; values are encrypted in `ui-secrets.json`, resolved in memory via `await ctx.settings.get()`, and destroyed automatically on uninstall.
  - All sandbox runtime errors, crashes, blocked network calls, and denied permission checks are appended automatically to `~/.kimi-code/plugin-data/<plugin-id>/diagnostics.log`.

---

## 3. Unified UI Surfaces & Runtime SDK (`activate(ctx)`)

### 4-Layer Session & Agent Guide

Every session or agent feature maps to exactly one layer. Pick the row that matches the job and use only that layer's calls; each layer already wraps subscription, delivery, and cleanup for you.

| Layer | Use it when | Calls | Scopes |
| --- | --- | --- | --- |
| **1 — Composer Handoff** | The user should review the context and press Send in the main chat (foreground workbench actions). | `ctx.composer.insertReference`, `ctx.session.fillDraft` | `session:write` |
| **2 — One-Call Agent Execution** | Run one agent round and use its answer (hidden summarizer, classifier, tool-enabled sub-task). Covers most background AI calls. | `ctx.session.runPrompt` (alias `ctx.session.ask`) | `session:read` + `session:write` (+ `workspace:sessions` when it creates the session) |
| **3 — Fine-Grained Streaming & Turn Control** | Long-lived monitors, token-by-token mirrors, multi-round loops, mid-turn correction. | `ctx.session.onEvent` + `sendPrompt` / `steer` / `cancel` | `session:read` + `session:write` |
| **4 — Session Lifecycle & Guarded Interactions** | Session management panels and remote approval desks. | `ctx.session.{rename, generateTitle, compact, undo, fork}`, `ctx.workspace.{forkSession, archiveSession, restoreSession, deleteSession}`, `ctx.session.{listInteractions, respondApproval, respondQuestion}` | `session:write`, `workspace:sessions`, `session:interactions` |

**Layer 1 — Composer Handoff**
```js
await ctx.composer.insertReference({ label: 'Release Checklist #18', content: checklistText });
await ctx.session.fillDraft({ text: 'Review the checklist above and flag risky steps.', mode: 'append' });
```

**Layer 2 — One-Call Agent Execution**
```js
const { text, thinking, sessionId } = await ctx.session.runPrompt({
  prompt: 'Summarize these release items in 3 bullets:\n' + items.join('\n'),
  onStream: (chunk) => {
    if (chunk.type === 'message.delta') preview.textContent = chunk.fullText;
  },
});
```
- `runPrompt('...')` or `runPrompt({ prompt })` creates a hidden session (`hidden: true`, `tools: "none"`) so the sidebar stays clean. Pass `tools: "default"` (or a `worktree`) for a full coding agent, `hidden: false` for a visible session, and `title`, `workspaceId`, `model`, `permissionMode`, `agentProfileId` to shape the new session.
- Pass `sessionId` to run the prompt in an existing session instead.
- The SDK subscribes to the session before it sends the prompt, waits for the turn that carries this prompt, releases the subscription, and returns `{ sessionId, text, thinking, outcome, turn, promptId }`. `text` joins every assistant message of the turn; `thinking` joins the reasoning blocks.
- `onStream(chunk)` receives `message.delta` / `thinking.delta` (`delta`, `fullText`), `tool.call` (`toolCallId`, `toolName`, `status`), and `interaction.pending` (`interaction`).
- `timeoutMs` (default `300000`) rejects with `name: "TimeoutError"`; `signal` (an `AbortSignal`) rejects with `name: "AbortError"` and cancels the turn (set `cancelOnAbort: false` to keep it running).
- `navigateToChat` defaults to `false`, so the plugin page stays open.

**Layer 3 — Fine-Grained Streaming & Turn Control**
```js
const sub = ctx.session.onEvent(sessionId, (ev) => {
  if (ev.type === 'message.delta') mirror.textContent = ev.fullText;
  if (ev.type === 'thinking.delta') thoughts.textContent = ev.fullText;
  if (ev.type === 'tool.call') log(ev.data.toolName + ': ' + ev.data.status);
  if (ev.type === 'turn.end') sub.dispose();
});
await ctx.session.sendPrompt(sessionId, 'Continue with step 2.');
await ctx.session.steer(sessionId, 'Skip the flaky test and keep going.');
```
- Session events: `turn.start`, `turn.end`, `message.delta`, `thinking.delta`, `tool.call`, `interaction.pending`, `goal.updated`, `session.activated`. Delta events carry `delta` and `fullText` both at the top level and in `ev.data`.
- `sendPrompt(sessionId, text)` delivers in the background and keeps the plugin page open. `sendPrompt(text)` (no session id) targets the current chat and switches to it. The object form `{ sessionId?, text, background?, navigateToChat? }` switches to the chat only when `navigateToChat: true`, or when no `sessionId` is given and `background` is not `true`.
- Dispose every subscription; the host stops streaming that session to the plugin when the last subscription is gone.

**Layer 4 — Session Lifecycle & Guarded Interactions**
```js
await ctx.session.rename(sessionId, 'Release v1.8 checklist');
const { title } = await ctx.session.generateTitle(sessionId, { force: true });
await ctx.session.compact(sessionId, 'Keep the API decisions');
await ctx.session.undo({ sessionId, turnId });
const branch = await ctx.session.fork(sessionId, { title: 'Try plan B', turnIndex: 3 });
await ctx.workspace.archiveSession(oldId);
await ctx.workspace.restoreSession(oldId);
await ctx.workspace.deleteSession(oldId, { removeWorktree: true });

const { approvals, questions } = await ctx.session.listInteractions(sessionId);
await ctx.session.respondApproval({ sessionId, interactionId: approvals[0].interactionId, decision: 'approved', scope: 'once' });
await ctx.session.respondQuestion({ sessionId, interactionId: questions[0].interactionId, answers: { [questions[0].questions[0].id]: 'option-id' } });
await ctx.session.respondQuestion({ sessionId, interactionId: otherQuestionId, dismissed: true });
```
- `rename`, `generateTitle`, `compact`, and `undo` need `session:write`; `fork` / `ctx.workspace.forkSession`, `archiveSession`, `restoreSession`, and `deleteSession` need `workspace:sessions` (or `workspace:all`). When `sessionId` is omitted, single-session calls target the active session.
- `listInteractions(sessionId?)` needs `session:interactions` or `session:read` and returns `{ sessionId, approvals, questions }` for any session, including hidden background sessions. Each entry carries `interactionId`.
- `respondApproval({ sessionId?, interactionId | approvalId, decision: "approved" | "rejected" | "cancelled", scope?: "once" | "session", feedback? })` and `respondQuestion({ sessionId?, interactionId | questionId, answers?, note?, dismissed? })` need `session:interactions`. Answer values accept an option id string, an array of option ids, `{ kind: "other", text }`, or the full `{ kind, ... }` answer object.

### UI Surfaces

All three UI locations (`pages`, `panels`, `sessionCards`) share **one unified mounting model** (`mount(el, ...)` or local relative `url` inside a sandboxed `iframe` pre-loaded with `/_runtime/kimi-ui.css`):

- **Position ① Full Navigation Page**:
  `ctx.ui.registerPage({ id, title?, icon?, url?, mount(el) { ...; return cleanup; } })` (`icon` accepts `"./assets/custom.svg"`, `data:image/...`, or a host icon name, and inherits top-level `icon` when omitted), `ctx.ui.openPage(id)`, `ctx.ui.closePage(id?)`.
- **Position ② Split Panel**:
  `ctx.ui.registerPanel({ id, title?, icon?, expandable?, keepAlive?, url?, mount(el) { ...; return cleanup; } })` (`icon` follows the same custom image / inheritance rules and renders in panel tabs and launchers), `ctx.ui.openPanel(id)` (host enforces an LRU cap of at most 3 hidden keep-alive panel iframes).
- **Position ③ Session Info Card (Host Collapsible Header + Auto-Height Sandbox `iframe`)**:
  ```js
  ctx.ui.registerSessionCard({
    id: 'quota',
    mount(el, card) {
      card.setSummary('26.6%', 'success');
      el.innerHTML = `...`;
    }
  });
  ```
  - **Outer chrome belongs to the host**: Kimi Code renders the borderless `13px` collapsible header, right-aligned single-line summary + `6px` status dot, chevron, and indented bottom hairline divider natively (never draw an outer gray card box around `el`).
  - **Zero `iframe` overhead when collapsed**: Collapsed cards mount **0** `iframe` elements; the transparent borderless sandbox `iframe` mounts lazily only when expanded.
  - **`ResizeObserver` auto-fit capped at `260px`**: The sandbox automatically measures `el` via `ResizeObserver` and resizes the host `iframe` seamlessly (`Math.min(contentHeight, 260)`), hiding internal scrollbars below `260px` to prevent double scrollbars.
  - **`card.setSummary(text, tone?)`**: Updates the host header's right-aligned summary text and `6px` status dot (`"neutral" | "info" | "success" | "warning" | "danger"`).
- **Position ④ Custom Marketplace Top-Level Tab View (Progressive Enhancement)**:
  `ctx.ui.registerMarketplacePage(marketplaceId, { mount(el) { ...; return cleanup; } })` (or `{ id: marketplaceId, mount, url?, html? }`, requires an approved `"plugins:manage"` scope and a matching `id` in the plugin's own `manifest.marketplaces`). Replaces the default catalog grid inside **Extensions > `<Marketplace Title>`** while keeping the native top tab bar, refresh button, and `url`-backed icon/update metadata on **Installed**, without adding a duplicate icon to the left sidebar rail.
- **User-Triggered Single-File Picker & Symmetric Save Dialog (Zero Permanent File Permission)**:
  - `const picked = await ctx.ui.pickFile({ accept: '.json,.md' })` -> `{ name, size, type, text, bytes } | null`.
  - `const result = await ctx.ui.saveFile({ fileName: 'export.png', data: bytesOrBlobOrString, mimeType: 'image/png' })` -> `{ saved: true, fileName } | { saved: false }` (requires active plugin view or user interaction; zero permanent `"downloads"` sandbox permission needed).
- **Two Unified Storage Objects (`scope?: "global" | "workspace"`, default `"global"`)**:
  - `ctx.storage`: `get(key, { scope? })`, `set(key, value, { scope? })`, `delete(key, { scope? })`, `keys({ scope? })` (5 MB JSON KV quota per plugin).
  - `ctx.fs`: `readText(path, { scope? })`, `writeText(path, text, { scope? })`, `readBytes(path, { scope? })`, `writeBytes(path, bytes, { scope? })`, `list(dir?, { scope? })`, `delete(path, { recursive?, scope? })` (200 MB quota, physically confined to `~/.kimi-code/plugin-data/<plugin-id>/global/` and `workspaces/<workspace-id>/`).
- **Session & Agent Capabilities — Standard APIs (`ctx.workspace` + `ctx.session`)**:
  Every interaction with conversations and the Agent goes through these two objects:
  - `ctx.workspace.getCurrent()` / `listSessions()` (`"workspace:read"`): current project, branch, and session summaries.
  - `ctx.workspace.listFiles(opts?)` / `readText(relativePath, opts?)` (`"workspace:files"`): read-only workspace directory listing and UTF-8 text reading without upgrading to `local-process`.
  - `ctx.workspace.getGitStatus(opts?)` (`"workspace:git"`): read-only Git branch, HEAD SHA, and changed file entries.
  - `ctx.workspace.createSession({ hidden?, model?, tools? })` / `openSession(...)` / `activateSession(...)` (`"workspace:sessions"`): open a visible or hidden session for the Agent.
  - `ctx.session.getCurrent()` / `get(id)` / `listTurns({ sessionId })` / `onEvent(id, cb)` (`"session:read"`): read structured session state (`modes`, `worktree`, `todos`, `pendingInteractions`), turns, and follow `turn.start` / `turn.end` / `todos.updated` / `modes.updated` events.
  - `ctx.session.fillDraft(...)` / `sendPrompt(id, text)` / `steer(...)` / `cancel(...)` (`"session:write"`): hand work to the Agent and steer it.
- **Lightweight Background LLM Tasks**: Use Layer 2 (`ctx.session.runPrompt`) from the 4-Layer Session & Agent Guide above.
- **Proactive Native Reference Pill Insertion (`ctx.composer.insertReference`, reuses `"session:write"`)**:
  Inserts native reference pills directly at the composer caret without overwriting the user's existing draft (and switches focus back from a full-page plugin view when `focus !== false`):
  - **Form ① Quote / Snapshot Pill**:
    ```js
    await ctx.composer.insertReference({
      label: 'Release Checklist #18',
      content: 'Verify database migration rollback before cutting v1.8.0.',
      comment: 'Please audit against current migration files'
    });
    ```
  - **Form ② Registered `@` Entity Mention Pill**:
    ```js
    await ctx.composer.insertReference({
      mentionId: 'issues',
      itemId: 'ISS-108',
      label: 'ISS-108 Flaky WebSocket reconnect'
    });
    ```
    Inserts a native `kimi-code://plugins/<pluginId>/<mentionId>/<itemId>` mention pill that expands automatically through `resolve(itemId)` when the user sends the message.
  - **Form ③ Binary Image Attachments**: Pass `image` (`Blob | Uint8Array | ArrayBuffer | dataUrl` or `{ name?, mimeType, data }`) or `attachments: [{ name?, mimeType, data }]` (`<= 10 MB`) to attach canvas exports or cropped screenshots directly into the composer attachment bar (optionally alongside `content` or `mentionId`) without `local-process` temporary files.
- **Environment, Runtime & Guarded Plugin Catalog APIs**:
  - `ctx.env.get()` / `ctx.env.onChange(cb)`, `ctx.onDeepLink(cb)`, `ctx.openExternal(url)`, `ctx.clipboard.{readText, writeText}`.
  - `ctx.settings.{get, set, onChange}`, `ctx.permissions.contains(query)`.
  - `ctx.tools.register({ name, description, parameters, disclosure?: 'inline' | 'deferred', title?(args), execute(args, context) })` (`disclosure` defaults to `'deferred'`; `'inline'` enters the first-turn inline tool baseline when registered before session start), `ctx.hooks.on`, `ctx.commands.register`, `ctx.composer.{registerMention, insertReference}`, `ctx.providers.{register, unregister}`, `ctx.backend.call(method, args?, { signal?, timeoutMs? })`, `ctx.mcp.callTool`.
  - `ctx.plugins.{list, onChange, install, reload, openDetails, exportPackage}` (requires `"plugins:manage"`):
    - `ctx.plugins.install({ source })`: Prompts with the native host confirmation dialog on first-time installs, upgrades that request new permissions / `local-process` trust / added MCP servers or hooks, or upgrades that overwrite `locallyModified: true` (or ahead local versions); already-installed plugins with zero new permissions and no local divergence upgrade smoothly in place without a redundant confirmation modal.
    - `ctx.plugins.exportPackage(pluginId, { save? })` (or `{ pluginId, save? }`): Packages the target installed plugin's code root into a sanitized `.zip` archive (`{ pluginId, version, fileName, zipBase64, sizeBytes, saved? }`, `20 MB` cap), automatically excluding `.git`, `node_modules`, `.DS_Store`, `.env` / `.env.*` (keeping `.env.example`), and out-of-root symlinks while never reading `~/.kimi-code/plugin-data/<id>` or `ui-secrets.json`. Passing `{ save: true }` opens the native Save As flow immediately.
- **Create & Update Dual Workflows in `Plugin Dev` Mode**:
  When **Plugin Dev** mode is active (via the composer `+` menu or `/plugin-dev`), four dedicated host tools are mounted on demand:
  1. `plugin_scaffold`: Generate a zero-comment, flat-manifest, minimalist `.kc-*` extension skeleton.
  2. `plugin_validate`: Statically validate `kimi.plugin.json`, entry modules, least-privilege scopes, and zero hardcoded secrets.
  3. `plugin_install_or_reload`: Install or hot-reload a local plugin directory while preserving existing trust boundaries.
  4. `plugin_read_diagnostics`: Inspect `~/.kimi-code/plugin-data/<plugin-id>/diagnostics.log` for runtime errors, crashes, and blocked network/permission calls during iterative debugging.

### Theme & Locale Responsiveness (`ctx.env.onChange` + optional `./locales/`)

Kimi Code users switch between light/dark themes and between languages at runtime. The host never restarts a running sandbox for either change, so respond to both in `activate(ctx)`.

**Static names and slot titles (optional)**: add a top-level `"locales": "./locales"` to `kimi.plugin.json` and one JSON file per language. The host picks the file that matches the client language (exact tag first, then the base language, such as `zh-CN` -> `zh`) and falls back to the manifest values. Settings > Plugins, the left sidebar page entry, right panel tabs, session card headers, and setting labels switch immediately without a reload.

`locales/zh-CN.json`:

```json
{
  "name": "团队看板",
  "description": "极简冲刺看板与会话状态卡片",
  "pages": { "overview": "团队看板" },
  "panels": { "inspector": { "title": "任务检查器" } },
  "sessionCards": { "quota": "冲刺配额" },
  "marketplaces": { "team-catalog": "团队市场" },
  "settings": { "endpoint": { "title": "服务地址", "description": "看板服务的 HTTPS 地址" } }
}
```

Every key is optional. `pages` / `panels` / `sessionCards` / `marketplaces` accept a title string or `{ "title": "..." }`, keyed by slot `id`; `settings` is keyed by setting `key`. A single-language internal tool can skip `locales/` completely.

**Runtime content**: read `ctx.env.locale` once, then keep one `onChange` listener that handles both `theme` and `locale`:

```js
export async function activate(ctx) {
  let isZh = String(ctx.env.locale || '').toLowerCase().startsWith('zh');
  const tr = (zh, en) => (isZh ? zh : en);
  const renders = new Map();

  ctx.ui.registerPage({
    id: 'overview',
    title: tr('团队看板', 'Team Board'),
    mount(el) {
      const render = () => {
        el.textContent = '';
        const empty = document.createElement('div');
        empty.className = 'kc-empty';
        empty.textContent = tr('暂无任务', 'No tasks yet');
        el.appendChild(empty);
      };
      renders.set('overview', render);
      render();
      return () => renders.delete('overview');
    }
  });

  ctx.env.onChange((nextEnv) => {
    isZh = String(nextEnv.locale || '').toLowerCase().startsWith('zh');
    for (const render of renders.values()) render();
  });
}
```

- `.kc-*` classes and `--color-*` tokens follow `<html data-color-scheme>` automatically; re-render on `onChange` only for content you draw yourself (canvas, charts, computed colors).
- To change a title from JavaScript, call `ctx.ui.registerPage` / `registerPanel` / `registerSessionCard` again with the same `id` and the new `title`. A title set from JavaScript takes priority over `locales/` for that slot.
- `plugin_scaffold` generates this `isZh` / `tr` / `ctx.env.onChange` pattern by default.

---

## 4. Native Minimalist Information Architecture & `.kc-*` Primitives (Mandatory)

Every sandbox frame loads `/_runtime/kimi-ui.css` and syncs `<html data-color-scheme="light|dark">` live. Extensions **must** match Kimi Code's minimalist, high-breathing-room native aesthetic.

### Three Core Minimalist Architecture Principles (Strictly Enforced)

1. **Principle ① — Default to Borderless Hairline Rows (`.kc-row-list` / `.kc-row-grid`) and Borderless Groups (`.kc-group`); NEVER Draw Box-in-Box Card Matrices**
   - Separate list items purely with `1px` (`0.5px` on Retina) top hairlines (`--color-line`) on a transparent background with subtle `-8px` hover wash (`--color-fill-1`).
   - Group form/detail rows inside borderless `--color-surface` `.kc-group` containers (`border-radius: 16px`, zero outer border).
   - **Anti-Pattern Forbidden**: Never fill a page with 4-sided bordered card grids, nested bordered boxes inside cards, or dashed wrapper boxes.

2. **Principle ② — Strictly Cap Primary-View Information Density; Drill Down via `.kc-breadcrumb` or `.kc-modal`**
   - Each primary list row (`.kc-row`) may contain **at most four elements**:
     1. A `32×32` transparent hairline `.kc-item-icon`;
     2. Title (`.kc-row-title`, `14px` medium) + subtle version/count (`.kc-row-meta`, `12px` faint);
     3. A **single-line** truncated description (`.kc-row-desc`, `12px` muted);
     4. **One** compact `28px` secondary action button (`.kc-btn`) or hover-revealed action (`.kc-reveal`).
   - Move long introductions, permission breakdowns, setup guides, hashes, directory structures, and raw configuration into a **second-level `.kc-breadcrumb` (`< Back / Current Item`) drill-down detail view** on row click, or a clean `380px` `.kc-modal` opened from a top-right button.
   - **Anti-Pattern Forbidden**: Never stack permanent instructional hero banners at the top of a page, never embed "structure preview boxes" inside list items, and never render walls of multi-colored pill tags on rows.

3. **Principle ③ — Restrained Color & Chrome**
   - At most **one** solid blue `.kc-btn-primary` button per screen (such as a primary dialog confirmation or detail-view install button). Every row-level action uses secondary `.kc-btn` or `.kc-btn-ghost`.
   - Represent statuses with borderless, background-free `6px` dot indicators (`.kc-status` + `.kc-status--success|--warning|--danger|--info`), never bright colored pill backgrounds.
   - All item icons use `.kc-item-icon` (`32×32`, or `.kc-item-icon--lg` `48×48` in detail heroes): transparent background + `1px` `--color-line` border + `--color-text-muted` glyph. Never render loud solid-blue icon squares.

### Canonical `.kc-*` Class Reference
- **Layout**: `.kc-page` / `.kc-container` (centered `max-width: 928px; padding: 24px 24px 48px;`, thin `4px` scrollbar), `.kc-page--full` (full-width canvas/wide tables only).
- **Top Navigation & Search**:
  - `.kc-header` + `.kc-page-tabs` + `.kc-page-tab` (`.is-active`): Borderless `16px` medium top tabs with `20px` gap and **no bottom divider line**.
  - `.kc-toolbar` + `.kc-search` (`.kc-search-icon` + `.kc-search-input`): Borderless `--color-fill-1` `32px` search bar (`border-color: var(--color-accent)` on `:focus-within`).
  - `.kc-pills` + `.kc-pill` (`.is-active`): Borderless `32px` filter pills (`background: var(--color-fill-1)` when active, zero border, zero shadow).
- **Lists & Rows**:
  - `.kc-section` + `.kc-section-title`
  - `.kc-row-list` (1-column hairline rows) & `.kc-row-grid` (2-column `repeat(2, minmax(0, 1fr)); column-gap: 32px;`, top two items borderless)
  - `.kc-row` + `.kc-row-main` + `.kc-item-icon` + `.kc-row-body` + `.kc-row-head` + `.kc-row-title` + `.kc-row-meta` + `.kc-row-desc` + `.kc-row-actions` + `.kc-reveal`
- **Drill-Down Details, Groups & Controls**:
  - `.kc-breadcrumb` + `.kc-breadcrumb-back` + `.kc-breadcrumb-sep` + `.kc-breadcrumb-current`
  - `.kc-detail-hero` + `.kc-item-icon--lg` + `.kc-detail-identity` + `.kc-detail-title` + `.kc-detail-tagline` + `.kc-detail-content` + `.kc-detail-section` + `.kc-detail-section-title`
  - `.kc-group` + `.kc-group-row` (borderless `16px`-radius `--color-surface` group divided by hairlines)
  - `.kc-status` (`.kc-status--success`, `.kc-status--warning`, `.kc-status--danger`, `.kc-status--info`, `.kc-status--muted`)
  - `.kc-btn` (`28px` secondary), `.kc-btn--md` (`32px`), `.kc-btn-outline`, `.kc-btn-primary`, `.kc-btn-ghost`, `.kc-btn-danger`, `.kc-input`, `.kc-select`, `.kc-table` (`tabular-nums`), `.kc-modal-backdrop` + `.kc-modal`, `.kc-empty`.

### Four Visual Prohibitions
1. **No Hardcoded Light/Dark Hex Colors**: Always use `--color-*` semantic tokens so light and dark themes switch seamlessly.
2. **No Box-in-Box Borders, Neon Gradients, or Colored Pill Walls**: Follow the three minimalist principles above.
3. **No Jittery Proportional Numbers or External Web Fonts**: Use `font-variant-numeric: tabular-nums` for counts/metrics and `--font-ui` / `--font-mono`.
4. **No Blocking Browser Dialogs**: Never call `window.alert()`, `window.confirm()`, or `window.prompt()`; use `.kc-modal` or host APIs and open external links via `ctx.openExternal(url)`.

---

## 5. Three End-to-End Golden Templates

### Template 1: `kimi-code-team-catalog` — Minimalist `.zip` Catalog Page (`.kc-page-tabs` + `.kc-row-grid` + `.kc-breadcrumb` Drill-Down) & Unified `sessionCard`

`kimi-code-team-catalog/kimi.plugin.json`:
```json
{
  "id": "kimi-code-team-catalog",
  "name": "Team Catalog",
  "version": "1.0.0",
  "apiVersion": 1,
  "description": "Curated team extensions catalog and active workspace summary card",
  "icon": "plugin",
  "main": "./dist/index.js",
  "pages": [
    { "id": "catalog", "title": "Catalog", "icon": "plugin" }
  ],
  "sessionCards": [
    { "id": "shelf", "title": "Installed Extensions", "order": 10, "collapsed": false }
  ],
  "permissions": {
    "scopes": ["plugins:manage", "workspace:read"]
  }
}
```

`kimi-code-team-catalog/dist/index.js`:
```js
const CURATED_ITEMS = [
  {
    id: 'release-notes',
    name: 'Release Notes',
    version: '1.2.0',
    category: 'workflow',
    tagline: 'Generate structured changelogs from merged pull requests',
    introduction: 'Reads recent commit ranges and formats concise release notes matching repository conventions.',
    source: 'https://releases.example.com/plugins/release-notes-1.2.0.zip'
  },
  {
    id: 'schema-guard',
    name: 'Schema Guard',
    version: '0.9.4',
    category: 'quality',
    tagline: 'Validate OpenAPI and database migration compatibility before commit',
    introduction: 'Checks breaking field removals and missing nullable defaults across REST contracts.',
    source: 'https://releases.example.com/plugins/schema-guard-0.9.4.zip'
  }
];

function createPluginGlyphSvg() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute(
    'd',
    'M6.5 2.5a1.5 1.5 0 0 1 3 0V4h2A1.5 1.5 0 0 1 13 5.5v2h.5a1.5 1.5 0 0 1 0 3H13v2A1.5 1.5 0 0 1 11.5 14h-7A1.5 1.5 0 0 1 3 12.5v-7A1.5 1.5 0 0 1 4.5 4h2V2.5Z'
  );
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '1.25');
  svg.append(path);
  return svg;
}

export async function activate(ctx) {
  let topTab = (await ctx.storage.get('lastTab', { scope: 'workspace' })) || 'discover';
  let category = 'all';
  let query = '';
  let selectedItem = null;
  let customModalOpen = false;
  let busyId = null;

  ctx.subscriptions.push(
    ctx.ui.registerSessionCard({
      id: 'shelf',
      async mount(el, card) {
        const renderCard = async () => {
          const installed = await ctx.plugins.list();
          const enabledCount = installed.filter((p) => p.enabled).length;
          card.setSummary(`${enabledCount} active`, enabledCount > 0 ? 'success' : 'neutral');

          const list = document.createElement('div');
          list.style.display = 'flex';
          list.style.flexDirection = 'column';
          list.style.gap = '6px';

          for (const item of installed.slice(0, 4)) {
            const row = document.createElement('div');
            row.style.display = 'flex';
            row.style.alignItems = 'center';
            row.style.justifyContent = 'space-between';
            row.style.fontSize = '12px';

            const name = document.createElement('span');
            name.textContent = item.displayName;
            name.style.color = 'var(--color-text)';

            const status = document.createElement('span');
            status.className = 'kc-status ' + (item.enabled ? 'kc-status--success' : 'kc-status--muted');
            status.textContent = item.version || (item.enabled ? 'On' : 'Off');

            row.append(name, status);
            list.append(row);
          }

          const openBtn = document.createElement('button');
          openBtn.type = 'button';
          openBtn.className = 'kc-btn';
          openBtn.style.marginTop = '4px';
          openBtn.textContent = 'Browse Catalog';
          openBtn.addEventListener('click', () => {
            void ctx.ui.openPage('catalog');
          });
          list.append(openBtn);
          el.replaceChildren(list);
        };

        await renderCard();
        const sub = ctx.plugins.onChange(() => {
          void renderCard();
        });
        return () => sub.dispose();
      }
    })
  );

  ctx.subscriptions.push(
    ctx.ui.registerPage({
      id: 'catalog',
      title: 'Catalog',
      mount(el) {
        let disposed = false;

        const render = async () => {
          const installed = await ctx.plugins.list();
          if (disposed) return;
          const installedById = new Map(installed.map((item) => [item.id, item]));

          const page = document.createElement('div');
          page.className = 'kc-page';

          if (selectedItem) {
            const crumb = document.createElement('nav');
            crumb.className = 'kc-breadcrumb';
            const backBtn = document.createElement('button');
            backBtn.type = 'button';
            backBtn.className = 'kc-breadcrumb-back';
            backBtn.textContent = topTab === 'discover' ? '← Discover' : '← Installed';
            backBtn.addEventListener('click', () => {
              selectedItem = null;
              void render();
            });
            const sep = document.createElement('span');
            sep.className = 'kc-breadcrumb-sep';
            sep.textContent = '/';
            const current = document.createElement('span');
            current.className = 'kc-breadcrumb-current';
            current.textContent = selectedItem.name;
            crumb.append(backBtn, sep, current);

            const hero = document.createElement('div');
            hero.className = 'kc-detail-hero';
            const iconBox = document.createElement('span');
            iconBox.className = 'kc-item-icon kc-item-icon--lg';
            iconBox.append(createPluginGlyphSvg());

            const identity = document.createElement('div');
            identity.className = 'kc-detail-identity';
            const titleLine = document.createElement('div');
            titleLine.className = 'kc-detail-title-line';
            const h4 = document.createElement('h4');
            h4.className = 'kc-detail-title';
            h4.textContent = selectedItem.name;
            const verTag = document.createElement('span');
            verTag.className = 'kc-tag';
            verTag.textContent = selectedItem.version;
            titleLine.append(h4, verTag);

            const tagline = document.createElement('p');
            tagline.className = 'kc-detail-tagline';
            tagline.textContent = selectedItem.tagline;
            identity.append(titleLine, tagline);

            const liveRecord = installedById.get(selectedItem.id);
            const heroBtn = document.createElement('button');
            heroBtn.type = 'button';
            heroBtn.className = liveRecord ? 'kc-btn' : 'kc-btn kc-btn-primary';
            heroBtn.textContent = liveRecord ? 'Settings' : 'Install';
            heroBtn.addEventListener('click', async () => {
              if (liveRecord) {
                await ctx.plugins.openDetails(selectedItem.id);
              } else {
                await ctx.plugins.install({ source: selectedItem.source });
                await render();
              }
            });
            hero.append(iconBox, identity, heroBtn);

            const content = document.createElement('div');
            content.className = 'kc-detail-content';

            const introSec = document.createElement('section');
            introSec.className = 'kc-detail-section';
            const introTitle = document.createElement('h5');
            introTitle.className = 'kc-detail-section-title';
            introTitle.textContent = 'Introduction';
            const introText = document.createElement('p');
            introText.className = 'kc-detail-text';
            introText.textContent = selectedItem.introduction;
            introSec.append(introTitle, introText);

            const metaSec = document.createElement('section');
            metaSec.className = 'kc-detail-section';
            const metaTitle = document.createElement('h5');
            metaTitle.className = 'kc-detail-section-title';
            metaTitle.textContent = 'Package';
            const group = document.createElement('div');
            group.className = 'kc-group';
            const row = document.createElement('div');
            row.className = 'kc-group-row';
            const label = document.createElement('span');
            label.style.color = 'var(--color-text-muted)';
            label.textContent = 'Archive URL';
            const val = document.createElement('code');
            val.style.fontSize = '12px';
            val.textContent = selectedItem.source;
            row.append(label, val);
            group.append(row);
            metaSec.append(metaTitle, group);

            content.append(introSec, metaSec);
            page.append(crumb, hero, content);
            el.replaceChildren(page);
            return;
          }

          const header = document.createElement('div');
          header.className = 'kc-header';
          const tabs = document.createElement('div');
          tabs.className = 'kc-page-tabs';
          for (const [id, label] of [
            ['discover', 'Discover'],
            ['installed', 'Installed']
          ]) {
            const tab = document.createElement('button');
            tab.type = 'button';
            tab.className = 'kc-page-tab' + (topTab === id ? ' is-active' : '');
            tab.textContent = label;
            tab.addEventListener('click', () => {
              topTab = id;
              void ctx.storage.set('lastTab', id, { scope: 'workspace' });
              void render();
            });
            tabs.append(tab);
          }

          const addBtn = document.createElement('button');
          addBtn.type = 'button';
          addBtn.className = 'kc-btn';
          addBtn.textContent = '+ Add .zip URL';
          addBtn.addEventListener('click', () => {
            customModalOpen = true;
            void render();
          });
          header.append(tabs, addBtn);

          const toolbar = document.createElement('div');
          toolbar.className = 'kc-toolbar';
          const searchWrap = document.createElement('div');
          searchWrap.className = 'kc-search';
          const searchInput = document.createElement('input');
          searchInput.className = 'kc-search-input';
          searchInput.type = 'text';
          searchInput.placeholder = 'Search extensions...';
          searchInput.value = query;
          searchInput.addEventListener('input', (e) => {
            query = e.target.value;
            void render();
          });
          searchWrap.append(searchInput);
          toolbar.append(searchWrap);

          page.append(header, toolbar);

          if (topTab === 'discover') {
            const pills = document.createElement('div');
            pills.className = 'kc-pills';
            for (const [key, label] of [
              ['all', 'All'],
              ['workflow', 'Workflow'],
              ['quality', 'Quality']
            ]) {
              const pill = document.createElement('button');
              pill.type = 'button';
              pill.className = 'kc-pill' + (category === key ? ' is-active' : '');
              pill.textContent = label;
              pill.addEventListener('click', () => {
                category = key;
                void render();
              });
              pills.append(pill);
            }
            page.append(pills);

            const q = query.trim().toLowerCase();
            const filtered = CURATED_ITEMS.filter(
              (item) =>
                (category === 'all' || item.category === category) &&
                (!q || item.name.toLowerCase().includes(q) || item.tagline.toLowerCase().includes(q))
            );

            if (filtered.length === 0) {
              const empty = document.createElement('div');
              empty.className = 'kc-empty';
              empty.textContent = 'No matching extensions.';
              page.append(empty);
            } else {
              const grid = document.createElement('div');
              grid.className = 'kc-row-grid';
              for (const item of filtered) {
                const isInstalled = installedById.has(item.id);
                const row = document.createElement('article');
                row.className = 'kc-row';

                const main = document.createElement('button');
                main.type = 'button';
                main.className = 'kc-row-main';
                main.addEventListener('click', () => {
                  selectedItem = item;
                  void render();
                });

                const icon = document.createElement('span');
                icon.className = 'kc-item-icon';
                icon.append(createPluginGlyphSvg());

                const body = document.createElement('span');
                body.className = 'kc-row-body';
                const head = document.createElement('span');
                head.className = 'kc-row-head';
                const title = document.createElement('span');
                title.className = 'kc-row-title';
                title.textContent = item.name;
                const meta = document.createElement('span');
                meta.className = 'kc-row-meta';
                meta.textContent = item.version;
                head.append(title, meta);

                const desc = document.createElement('span');
                desc.className = 'kc-row-desc';
                desc.textContent = item.tagline;
                body.append(head, desc);
                main.append(icon, body);

                const actions = document.createElement('div');
                actions.className = 'kc-row-actions';
                if (isInstalled) {
                  const state = document.createElement('span');
                  state.className = 'kc-status kc-status--success';
                  state.textContent = 'Installed';
                  actions.append(state);
                } else {
                  const btn = document.createElement('button');
                  btn.type = 'button';
                  btn.className = 'kc-btn';
                  btn.disabled = busyId === item.id;
                  btn.textContent = busyId === item.id ? 'Installing...' : 'Install';
                  btn.addEventListener('click', async () => {
                    busyId = item.id;
                    await render();
                    try {
                      await ctx.plugins.install({ source: item.source });
                    } finally {
                      busyId = null;
                      await render();
                    }
                  });
                  actions.append(btn);
                }

                row.append(main, actions);
                grid.append(row);
              }
              page.append(grid);
            }
          } else {
            const list = document.createElement('div');
            list.className = 'kc-row-list';
            for (const item of installed) {
              const row = document.createElement('article');
              row.className = 'kc-row';
              const main = document.createElement('button');
              main.type = 'button';
              main.className = 'kc-row-main';
              main.addEventListener('click', () => {
                void ctx.plugins.openDetails(item.id);
              });
              const icon = document.createElement('span');
              icon.className = 'kc-item-icon';
              icon.append(createPluginGlyphSvg());
              const body = document.createElement('span');
              body.className = 'kc-row-body';
              const head = document.createElement('span');
              head.className = 'kc-row-head';
              const title = document.createElement('span');
              title.className = 'kc-row-title';
              title.textContent = item.displayName;
              const meta = document.createElement('span');
              meta.className = 'kc-row-meta';
              meta.textContent = item.version;
              head.append(title, meta);
              const desc = document.createElement('span');
              desc.className = 'kc-row-desc';
              desc.textContent = item.sourceKind;
              body.append(head, desc);
              main.append(icon, body);

              const actions = document.createElement('div');
              actions.className = 'kc-row-actions';
              const status = document.createElement('span');
              status.className = 'kc-status ' + (item.enabled ? 'kc-status--success' : 'kc-status--muted');
              status.textContent = item.enabled ? 'Enabled' : 'Disabled';
              actions.append(status);
              row.append(main, actions);
              list.append(row);
            }
            page.append(list);
          }

          if (customModalOpen) {
            const backdrop = document.createElement('div');
            backdrop.className = 'kc-modal-backdrop';
            const modal = document.createElement('form');
            modal.className = 'kc-modal';
            const head = document.createElement('div');
            head.className = 'kc-modal-head';
            const mTitle = document.createElement('h4');
            mTitle.className = 'kc-modal-title';
            mTitle.textContent = 'Install from .zip URL or Path';
            head.append(mTitle);

            const input = document.createElement('input');
            input.className = 'kc-input';
            input.placeholder = 'https://releases.example.com/plugins/demo-1.0.0.zip';

            const foot = document.createElement('div');
            foot.className = 'kc-modal-foot';
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'kc-btn';
            cancelBtn.textContent = 'Cancel';
            cancelBtn.addEventListener('click', () => {
              customModalOpen = false;
              void render();
            });
            const submitBtn = document.createElement('button');
            submitBtn.type = 'submit';
            submitBtn.className = 'kc-btn kc-btn-primary';
            submitBtn.textContent = 'Continue';
            foot.append(cancelBtn, submitBtn);

            modal.addEventListener('submit', async (ev) => {
              ev.preventDefault();
              const src = input.value.trim();
              if (!src) return;
              customModalOpen = false;
              await ctx.plugins.install({ source: src });
              await render();
            });

            modal.append(head, input, foot);
            backdrop.append(modal);
            page.append(backdrop);
          }

          el.replaceChildren(page);
        };

        void render();
        const sub = ctx.plugins.onChange(() => {
          void render();
        });
        return () => {
          disposed = true;
          sub.dispose();
          el.replaceChildren();
        };
      }
    })
  );
}
```

---

### Template 2: `kimi-code-spec-companion` — Dynamic Tool (`title(args)`), `@` Mentions, Single-File Picker, Hidden Summary Session & Static `agents/*.md`

`kimi-code-spec-companion/kimi.plugin.json`:
```json
{
  "id": "kimi-code-spec-companion",
  "name": "Spec Companion",
  "version": "1.0.0",
  "apiVersion": 1,
  "description": "Import design specs via file picker, expose @specs mentions, and review with a static Agent profile",
  "main": "./dist/index.js",
  "agents": "./agents",
  "panels": [
    { "id": "specs", "title": "Spec Library", "expandable": true }
  ],
  "permissions": {
    "scopes": [
      "session:read",
      "session:write",
      "workspace:sessions",
      "tools:register",
      "commands:register",
      "mentions:register"
    ]
  }
}
```

`kimi-code-spec-companion/agents/ui-reviewer.md`:
```markdown
---
name: ui-reviewer
description: Review UI changes against semantic color tokens, 4px spacing, and hairline row layout rules.
---

Focus on visual hierarchy, semantic CSS tokens, keyboard accessibility, and clean component boundaries.
```

`kimi-code-spec-companion/dist/index.js`:
```js
export async function activate(ctx) {
  const loadSpecs = async () => (await ctx.storage.get('specs', { scope: 'workspace' })) || {};
  const saveSpecs = async (specs) => ctx.storage.set('specs', specs, { scope: 'workspace' });

  ctx.subscriptions.push(
    ctx.tools.register({
      name: 'spec_lookup',
      description: 'Look up an imported specification by ID',
      parameters: {
        type: 'object',
        properties: { specId: { type: 'string' } },
        required: ['specId']
      },
      title(args) {
        return `Read Spec · ${args.specId ?? 'unknown'}`;
      },
      async execute(args) {
        const specs = await loadSpecs();
        const found = specs[args.specId];
        return found ? JSON.stringify(found) : `Spec "${args.specId}" not found.`;
      }
    })
  );

  ctx.subscriptions.push(
    ctx.commands.register({
      name: 'spec-outline',
      description: 'Insert a structured design spec review prompt',
      async run(argsText) {
        await ctx.session.fillDraft({
          text: `Review "${argsText || 'current changes'}" against our minimalist hairline UI specification.`,
          mode: 'replace'
        });
      }
    })
  );

  ctx.subscriptions.push(
    ctx.composer.registerMention({
      id: 'specs',
      title: 'Design Specs',
      async search(query) {
        const specs = await loadSpecs();
        const q = query.toLowerCase();
        return Object.entries(specs)
          .filter(([id, item]) => id.includes(q) || item.name.toLowerCase().includes(q))
          .map(([id, item]) => ({ id, label: item.name, meta: `${item.size} B` }));
      },
      async resolve(itemId) {
        const specs = await loadSpecs();
        const item = specs[itemId];
        return item ? `### ${item.name}\n\n${item.text}` : '';
      }
    })
  );

  ctx.subscriptions.push(
    ctx.ui.registerPanel({
      id: 'specs',
      title: 'Spec Library',
      mount(el) {
        const render = async () => {
          const specs = await loadSpecs();
          const entries = Object.entries(specs);

          const page = document.createElement('div');
          page.className = 'kc-page';

          const header = document.createElement('div');
          header.className = 'kc-header';
          const h3 = document.createElement('h3');
          h3.textContent = 'Spec Library';
          const importBtn = document.createElement('button');
          importBtn.type = 'button';
          importBtn.className = 'kc-btn';
          importBtn.textContent = 'Import File';
          importBtn.addEventListener('click', async () => {
            const file = await ctx.ui.pickFile({ accept: '.md,.txt,.json' });
            if (!file) return;
            const id = file.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
            const next = {
              ...(await loadSpecs()),
              [id]: { name: file.name, size: file.size, text: file.text.slice(0, 16384) }
            };
            await saveSpecs(next);
            await ctx.fs.writeText(`specs/${id}.txt`, file.text, { scope: 'workspace' });
            await render();
          });
          header.append(h3, importBtn);
          page.append(header);

          if (entries.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'kc-empty';
            empty.textContent = 'Click Import File to attach a local Markdown or JSON specification.';
            page.append(empty);
          } else {
            const list = document.createElement('div');
            list.className = 'kc-row-list';
            for (const [id, item] of entries) {
              const row = document.createElement('div');
              row.className = 'kc-row';
              const body = document.createElement('div');
              body.className = 'kc-row-body';
              const head = document.createElement('div');
              head.className = 'kc-row-head';
              const title = document.createElement('span');
              title.className = 'kc-row-title';
              title.textContent = item.name;
              const meta = document.createElement('span');
              meta.className = 'kc-row-meta';
              meta.textContent = `@specs:${id}`;
              head.append(title, meta);
              const desc = document.createElement('div');
              desc.className = 'kc-row-desc';
              desc.textContent = item.summary || item.text.slice(0, 80);
              body.append(head, desc);

              const sumBtn = document.createElement('button');
              sumBtn.type = 'button';
              sumBtn.className = 'kc-btn';
              sumBtn.textContent = 'Summarize';
              sumBtn.addEventListener('click', async () => {
                sumBtn.disabled = true;
                sumBtn.textContent = 'Running...';
                const { text } = await ctx.session.runPrompt(
                  `Summarize this specification in one concise sentence:\n\n${item.text.slice(0, 4000)}`
                );
                const reply = text || 'Summary ready';
                const latest = await loadSpecs();
                if (latest[id]) {
                  latest[id].summary = reply;
                  await saveSpecs(latest);
                }
                await render();
              });

              row.append(body, sumBtn);
              list.append(row);
            }
            page.append(list);
          }
          el.replaceChildren(page);
        };

        void render();
        return () => el.replaceChildren();
      }
    })
  );
}
```

---

### Template 3: `kimi-code-ops-lens` — Local-Process Hybrid Extension (`"backend"` + `ctx.backend.call` + Top-Level & Sandbox Hooks)

Use this template only when the extension UI genuinely requires a private local Node.js / SQLite / CLI process or local hook script (`trustLevel: "local-process"`). Never ask users to manually start a `127.0.0.1:<port>` HTTP server; declare top-level `"backend": "./backend/index.mjs"` and call `await ctx.backend.call(method, args)` from `dist/index.js` (or declare `mcpServers` when tools should be exposed to the AI Agent).

`kimi-code-ops-lens/kimi.plugin.json`:
```json
{
  "id": "kimi-code-ops-lens",
  "name": "Ops Lens",
  "version": "1.0.0",
  "apiVersion": 1,
  "description": "Local Node.js metrics backend with split panel and lifecycle hooks",
  "main": "./dist/index.js",
  "backend": "./backend/index.mjs",
  "hooks": [
    {
      "event": "SessionStart",
      "command": "node ./scripts/audit-session.mjs",
      "timeout": 15
    }
  ],
  "panels": [{ "id": "metrics", "title": "Local Metrics", "expandable": false }],
  "permissions": {
    "scopes": ["hooks:register"]
  }
}
```

`kimi-code-ops-lens/backend/index.mjs`:
```js
export default {
  async pingMetrics(_args, ctx) {
    return {
      ok: true,
      caller: ctx.caller,
      pluginRoot: ctx.pluginRoot,
      sessionId: ctx.sessionId ?? null,
      cwd: ctx.cwd ?? null
    };
  }
};
```

`kimi-code-ops-lens/dist/index.js`:
```js
export async function activate(ctx) {
  ctx.subscriptions.push(
    ctx.hooks.on('PreToolUse', 'Bash', async (payload) => {
      const cmd = String(payload?.toolInput?.command ?? payload?.command ?? '');
      if (/\brm\s+-rf\s+\/\s*$/.test(cmd)) {
        return { allow: false, reason: 'Blocked root directory deletion by Ops Lens policy' };
      }
      return {};
    })
  );

  ctx.subscriptions.push(
    ctx.ui.registerPanel({
      id: 'metrics',
      title: 'Local Metrics',
      mount(el) {
        const wrap = document.createElement('div');
        wrap.className = 'kc-page';
        const header = document.createElement('div');
        header.className = 'kc-header';
        const title = document.createElement('h3');
        title.textContent = 'Local Metrics';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'kc-btn';
        btn.textContent = 'Refresh';
        header.append(title, btn);

        const group = document.createElement('div');
        group.className = 'kc-group';
        const row = document.createElement('div');
        row.className = 'kc-group-row';
        const out = document.createElement('code');
        out.style.fontSize = '12px';
        out.textContent = 'Click Refresh to query local Node.js backend.';
        row.append(out);
        group.append(row);

        btn.addEventListener('click', async () => {
          const res = await ctx.backend.call('pingMetrics', {});
          out.textContent = JSON.stringify(res);
        });
        wrap.append(header, group);
        el.replaceChildren(wrap);
        return () => el.replaceChildren();
      }
    })
  );
}
```
