---
name: create-kimi-plugin
description: "Create or iteratively update a Kimi Code extension plugin using the flat top-level kimi.plugin.json (apiVersion 1 + main) + activate(ctx) ES module + native borderless .kc-page / .kc-workbench UI + unified mount(el) pages, panels, and sessionCards + background execution & local Node.js bridges (private top-level backend + ctx.backend.call, Agent-facing mcpServers + ctx.mcp.callTool, and top-level hooks). Works both inside Kimi Code /plugin-dev mode and in external coding agents (Claude Code, Cursor, Codex)."
---

# Create & Update Kimi Code Extensions (`create-kimi-plugin`)

Use this guide to build a new Kimi Code extension from scratch (**Create**) or iterate on an existing extension (**Update**) against the flat top-level `kimi.plugin.json` contract (`apiVersion: 1` + `"main": "./dist/index.js"` + `export async function activate(ctx)`).

---

## 0. Anti-Knockoff-Chat & Anti-AI-Slop Borderless Design Iron Rules (Read Before Writing Any UI)

1. **NEVER Rebuild a Chat Client Inside a Plugin `iframe` (Anti-Knockoff-Chat Rule)**:
   - **Strictly forbidden**: Hand-rolling message bubble streams, collapsible "thinking" accordions, streaming markdown chat logs, or fake multi-button chat input boxes inside a plugin `iframe`.
   - **Correct boundary**: Extensions exist solely as **decision inboxes, status dashboards, and structured context feeders into Kimi Code's native conversation** (`ctx.composer.insertReference`, `ctx.session.fillDraft`, `ctx.session.sendPrompt`, `ctx.workspace.createSession`, `ctx.workspace.openSession`). When a workflow belongs to a full external web application, open it via `ctx.openExternal(url)` or hand off to a native session instead of cloning a chat UI in an `iframe`.
2. **Choose the Right Page Layout & Eliminate Box-in-Box / Double Topbars**:
   - **Simple settings, catalogs, or single-list views**: Use `.kc-page` (`max-width: 928px`, centered breathing layout).
   - **Multi-module workbench views**: Use full-bleed borderless `.kc-workbench` + `.kc-workbench-rail` (`.kc-workbench-item`) + `.kc-workbench-main` (`.kc-workbench-header` + `.kc-workbench-body`), occupying `100%` width and `100dvh` height with zero outer margin and zero outer border-radius so it joins Kimi Code's left sidebar seamlessly.
   - **Strictly forbidden**: **NEVER** nest large rounded bordered card boxes inside `.kc-page` ("box-in-box-in-box"), and **NEVER** draw a duplicate top-level plugin banner/title bar (the host `PluginPageView` already provides a borderless window drag strip without a duplicate title or bottom border).
3. **Visual, Focus & Class-Name Restraint**:
   - **At most 1 `.kc-btn-primary`** solid accent button visible per screen; all secondary and row actions use `.kc-btn` or `.kc-btn-ghost`.
   - **NEVER overwrite `innerHTML` / `replaceChildren` of the whole page inside an `input` event listener** — tearing down `<input>` or `<textarea>` on keystrokes destroys focus, cursor position, and CJK IME composition. Mount inputs once and update only the list/results container locally.
   - **NEVER hallucinate `.kc-*` class names** — use only official classes from `/_runtime/kimi-ui.css` (listed in Section 4; statically verified by `plugin_validate`) or plugin-scoped custom classes explicitly defined in your own `<style>` / `.css`.

---

## 1. Dual-Environment Workflow: `/plugin-dev` Mode vs. External Agents (Claude Code / Cursor / Codex)

Check whether `plugin_validate` and `plugin_install_or_reload` are available in your tool list, and inspect whether `~/.kimi-code/plugins/managed/<plugin-id>/` or the target plugin directory already exists. Never invoke unimplemented top-level CLI subcommands — Kimi Code CLI has **no** standalone `kimi plugin ...` subcommand; installation and hot reload happen through `plugin_install_or_reload` (in `/plugin-dev`), **Kimi Code Desktop -> Extensions**, or the interactive TUI `/plugins` slash command.

### Mode 1 — Inside Kimi Code `/plugin-dev` Mode (Preferred When Host Tools Are Mounted)
When **Plugin Dev** mode is active (toggled via `/plugin-dev` or the composer `+` menu), call the four dedicated host tools directly:
1. **`plugin_scaffold`**: Generate a zero-comment flat-manifest skeleton (`kimi.plugin.json`, `kimi-plugin.d.ts`, `dist/index.js`, and optional `backend/index.mjs`) with focus-safe local list rendering.
2. **`plugin_validate`**: Statically validate `kimi.plugin.json`, entry module paths, least-privilege `permissions.scopes`, unknown `.kc-*` class hallucinations, and zero leaked secrets until `valid: true` with `0` errors and `0` warnings.
3. **`plugin_install_or_reload`**:
   - Pass `{ pluginDir }` when installing or syncing from an external development directory (`source: "local-path"`).
   - Pass `{ pluginId }` (omit `pluginDir`!) when editing an already-installed plugin in place inside `~/.kimi-code/plugins/managed/<plugin-id>/` — this preserves `git` / `github` / `zip-url` source metadata and `installedContentHash` (`locallyModified: true`) while hot-reloading open pages, split panels, and session cards in place within `0.2s` without needing a `version` bump.
4. **`plugin_read_diagnostics`**: Inspect `~/.kimi-code/plugin-data/<plugin-id>/diagnostics.log` first whenever debugging an installed plugin.

### Mode 2 — In External General Agents (Claude Code, Cursor, Codex, or Standard Shell Sessions)
When `plugin_*` host tools are not mounted:
1. **Enable UI Extensions**: Ensure `ui_plugins = true` is set under `[experimental.desktop]` (and `[experimental.cli]` if needed) in `~/.kimi-code/config.toml`, or turn on **Settings > Experimental > UI Extensions** in Kimi Code Desktop.
2. **Create Standard Package Layout + Zero-Cost Static Type Check (`kimi-plugin.d.ts`)**:
   - Create `kimi.plugin.json` at the plugin root and copy `references/kimi-plugin.d.ts` (located alongside this `SKILL.md`, or from `skills/create-kimi-plugin/references/kimi-plugin.d.ts` in `MoonshotAI/kimi-code`) to `<plugin-root>/kimi-plugin.d.ts`.
   - At the top of `dist/index.js`, add JSDoc type-checking against `kimi-plugin.d.ts`:
     ```js
     /// <reference path="../kimi-plugin.d.ts" />
     // @ts-check

     /** @param {KimiPluginContext} ctx */
     export async function activate(ctx) {
       // Full IDE & tsc type checking for ctx.ui, ctx.session, ctx.workspace, ctx.backend, etc.
     }
     ```
   - Run `npx tsc --ignoreConfig --noEmit --allowJs --checkJs --strict --lib ES2022,DOM --target ES2022 --module ESNext dist/index.js` to catch any mistyped `ctx.*` calls before opening Desktop.
3. **Install & Live-Preview in Kimi Code Desktop (or TUI `/plugins`)**:
   - In **Kimi Code Desktop**: Open **Extensions -> `+` -> Install from local directory** (or open **Extensions -> Installed** and click the **Reload** button on the top-right of the plugin page / details view).
   - Editing files directly inside `~/.kimi-code/plugins/managed/<plugin-id>/` triggers automatic debounced file-watch hot reload on enabled UI plugins without bumping `version`.
   - In **Kimi Code TUI**: Run `/plugins install /path/to/kimi-code-team-board` or `/plugins reload` inside an interactive TUI session.

### Diagnostics Troubleshooting Decision Table (Do NOT Search Host Source Code)
Never search, grep, or read Kimi Code host/client/server source code to diagnose extension issues. Read `~/.kimi-code/plugin-data/<plugin-id>/diagnostics.log` (or call `plugin_read_diagnostics`) and map every tag directly to one fix:
- `[permission-unapproved]`: The requested scope or sandbox capability is already declared in `kimi.plugin.json`, not yet approved (or disabled) by the user in plugin settings. **Action**: Ask the user to click **Review & allow permissions** in the extension container / **Extensions > Installed** (or run `plugin_install_or_reload({ pluginId, grantPermissions: true })` during local `/plugin-dev` testing). Do not rewrite already-declared scopes.
- `[permission-undeclared]`: The extension called a `ctx.*` method whose required scope/sandbox permission is missing from `kimi.plugin.json`. **Action**: Add the missing scope to `permissions.scopes` (or `permissions.sandbox`) in `kimi.plugin.json`, validate, and reload.
- `[network-blocked]`: Outbound `fetch` or external view URL targeted an origin missing from `permissions.network` (or not yet approved). **Action**: Add the exact HTTPS or localhost origin to `permissions.network` in `kimi.plugin.json`, validate, and reload.
- `[runtime-error]` (and `[crash]` / `[timeout]`): Uncaught exception or rejected promise thrown by the plugin's own script (`dist/index.js`). **Action**: Fix the bug directly in the plugin's local JS/TS code using the logged message, validate, and reload.

**Operational Rule**: Always use `plugin_install_or_reload`, `ctx.plugins.install({ source })`, Kimi Code Desktop **Extensions**, or interactive TUI `/plugins install <dir|zipUrl>`. Never read internal server credential files or hand-craft raw loopback management HTTP requests with bearer tokens.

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
  "modes": [
    {
      "id": "orchestrator",
      "title": "Orchestrator",
      "description": "Dispatch parallel subtasks",
      "icon": "git-branch",
      "slashCommand": "orchestrate",
      "tools": ["dispatch_subtask", "inspect_subtasks"],
      "systemReminder": "./prompts/orchestrator.md"
    }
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
  - **Packaged relative image path (recommended)**: `"./icon.svg"` or `"./assets/icon.png"` inside the plugin directory (supports `.svg`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.ico`, `.avif`, file size `<= 256 KB`).
  - **Inline `data:image/...` Data URI**: Safe `data:image/(svg+xml|png|jpeg|jpg|gif|webp|avif|x-icon|vnd.microsoft.icon);base64,...` (or `;utf8,...`) string up to `256 KB`.
  - **Host built-in icon name**: Built-in monochrome glyph name such as `"plugin"`, `"blocks"`, `"database"`, `"layout-grid"`, `"kanban"`, `"globe"`, `"terminal"`, or `"sparkles"`.
  - **Automatic inheritance**: When `pages[].icon` or `panels[].icon` (or `registerPage` / `registerPanel` `icon`) is omitted, it inherits the plugin's top-level `icon` before falling back to `"plugin"`.
- **Declarative Session-Level `"modes"` (Tool Gating, `<system-reminder>` Injection, `+` Menu & Slash Toggle)**:
  - Declare optional top-level `"modes"` in `kimi.plugin.json` (`[{ id, title, description?, icon?, slashCommand?, tools?, systemReminder? }]`), with i18n overrides in `locales/<lang>.json` via `modes.<id>.title` / `modes.<id>.description` (or nested `modes: { <id>: { title, description } }`).
  - `systemReminder` accepts a packaged relative `.md` or `.txt` file path inside the plugin root (verified via `realpath` against traversal, `<= 32 KB`). While `<pluginId>:<modeId>` is active on a session, Kimi Code injects that mode's `systemReminder` on each user turn and stops injecting as soon as the mode is turned off.
  - **Session-gated tools**: Any plugin tool (`ctx.tools.register` or plugin `mcpServers` tool) listed in `modes[].tools` of an enabled plugin is **exposed to the model and callable only in sessions where a claiming mode is active**; plugin tools not listed in any `modes[].tools` retain their default session-wide behavior.
  - **Client UI**: Enabled plugin modes appear automatically in the composer `+` menu, register `/<slashCommand>` for instant toggling, and render an active mode pill in the composer toolbar (with mode icon, localized title, owning plugin icon, and click-to-dismiss `×`); plugins can also read `session.modes.pluginModes` (`"session:read"`) and toggle their own mode via `await ctx.session.setMode(modeId, active)` (`"session:write"`).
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
   - **Automatic background boot without opening UI**: As soon as a plugin declares `"activationEvents"` (`"onStartup"`, `"onSessionOpen"`, `"onToolCall"`, or `"onToolCall:<toolName>"`), or declares and the user approves **any** of `"tools:register"`, `"hooks:register"`, `"commands:register"`, `"mentions:register"`, or `"providers:register"` in `permissions.scopes` — or declares top-level `"marketplaces"` together with `"main"` and an approved `"plugins:manage"` scope — the client automatically boots the hidden background sandbox when that activation condition occurs and runs `activate(ctx)`.

2. **Tier 2A — Private Local Node.js Backend (Top-Level `"backend"` + `ctx.backend.call`, Never Exposed to LLM Tool Tables)**:
   - Declare `"backend"` at the top level of `kimi.plugin.json` as a relative `.js` / `.mjs` / `.cjs` module path inside the plugin root (`"backend": "./backend/index.mjs"` or `{ "entry": "./backend/index.mjs", "env": { "CUSTOM_FLAG": "1" } }`).
   - Export plain async methods from `./backend/index.mjs`:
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
   - Call from `dist/index.js`: `const res = await ctx.backend.call('compilePdf', { texFile: 'main.tex' }, { signal, timeoutMs });`
   - **Host-managed pooled single process & `\n`-only NDJSON framing**: Kimi Code hosts `"backend"` using its built-in Node runtime (`KIMI_BUNDLED_NODE_PATH` / Electron `ELECTRON_RUN_AS_NODE=1` / native CLI `__plugin_run_node` / `process.execPath`), decodes UTF-8 strictly via `StringDecoder('utf8')` splitting only on `\n`, pools at most **1** child process per plugin, sets `cwd` to `KIMI_PLUGIN_ROOT`, pre-creates `KIMI_PLUGIN_DATA_DIR`, and injects `KIMI_CODE_HOME`, `KIMI_PLUGIN_ROOT`, `KIMI_PLUGIN_DATA_DIR`, `KIMI_CODE_BASE_URL`, `KIMI_CODE_OAUTH_HOST`, and `KIMI_MSH_*`.
   - **Anti-Pattern Strictly Forbidden**: **NEVER** instruct a developer or user to manually start a `127.0.0.1:<port>` / `localhost:<port>` local HTTP server and connect to it with `fetch()` just to call local Node.js from a UI plugin. Always declare top-level `"backend": "./backend/index.mjs"` and call `await ctx.backend.call(method, args)`.

   **Tier 2B — Agent-Facing Managed MCP Servers (`mcpServers` + `ctx.mcp.callTool`)**:
   - Declare standard `mcpServers` (`command`/`args`/`env` or `url`) when tools should be exposed to AI Agent sessions (and optionally invoked from the UI via `ctx.mcp.callTool('<serverName>', '<toolName>', args)`).

3. **Tier 3 — Local Node.js Event Scripts (Top-Level `"hooks"`)**:
   - Declare top-level `"hooks"` in `kimi.plugin.json` (`[{ "event", "matcher"?, "command", "timeout"? }]`) so the backend spawns a local script per lifecycle or tool event (`SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`, etc.; `cwd` defaults to `KIMI_PLUGIN_ROOT` with `KIMI_CODE_HOME` and `KIMI_PLUGIN_ROOT` injected in `env`; `timeout` is `1`–`600` seconds, default `30`s).
   - Use **top-level `"hooks"`** (`trustLevel: "local-process"`) when the hook needs local Node.js / OS filesystem or git inspection or headless CLI execution; use **`ctx.hooks.on(event, matcher?, fn)`** (`trustLevel: "sandbox"`, `"hooks:register"` scope, `4s` timeout) for fast in-memory JS policy checks.

- **`permissions.network`**: Outbound HTTP(S) / WS(S) origin allowlist for `ctx.net.fetch` (or global `fetch`) and `ctx.ui.openBrowser`. Supports origins (`https://board.example.com` or `https://board.example.com/*`), multi-label HTTPS subdomain wildcards (`https://*.studio.example.com`), fixed loopback ports (`http://localhost:<port>` / `http://127.0.0.1:<port>`), and loopback dynamic port wildcards (`http://127.0.0.1:*` / `http://localhost:*`, plus `https://127.0.0.1:*` / `https://localhost:*`) for local companion web apps that bind a dynamic port (`:*` is strictly limited to `127.0.0.1` and `localhost`, never injected into `script-src`, and host internal ports remain blocked).
- **`permissions.sandbox`**: Subset of `"clipboardRead" | "clipboardWrite" | "downloads" | "media" | "openExternal"`.
- **`permissions.scopes`** (confirmed at install time; no runtime dynamic permission requests):
  - `"session:read"`: `ctx.session.getCurrent / get / getMessages / listTurns / onEvent / listInteractions` (also required by `ctx.session.runPrompt / ask`).
  - `"session:write"`: `ctx.session.fillDraft / sendPrompt / runPrompt / ask / steer / cancel / rename / generateTitle / compact / undo / setMode` and `ctx.composer.insertReference` (`runPrompt / ask` requires `"session:read"` + `"session:write"`, plus `"workspace:sessions"` when `sessionId` is omitted).
  - `"session:interactions"`: `ctx.session.listInteractions / respondApproval / respondQuestion`.
  - `"workspace:read"`: `ctx.workspace.getCurrent / listSessions` (never grants background access to project source files; for single-file user imports, call `ctx.ui.pickFile({ accept? })`).
  - `"workspace:files"`: `ctx.workspace.listFiles / readText` (read-only inside workspace/worktree, guarded by `realpath` and sensitive-file checks).
  - `"workspace:git"`: `ctx.workspace.getGitStatus`.
  - `"workspace:sessions"`: `ctx.workspace.createSession / openSession / activateSession / removeMergedWorktree / removeWorktree / forkSession / archiveSession / restoreSession / deleteSession`, `ctx.session.fork`, and `ctx.session.runPrompt / ask` when `sessionId` is omitted.
  - `"workspace:all"`: `ctx.workspace.listWorkspaces`.
  - `"tools:register"`: `ctx.tools.register` (`disclosure?: 'inline' | 'deferred'`, default `'deferred'`).
  - `"hooks:register"`: `ctx.hooks.on`.
  - `"commands:register"`: `ctx.commands.register`.
  - `"mentions:register"`: `ctx.composer.registerMention`.
  - `"providers:register"`: `ctx.providers.register / unregister` (`http`, `acp`, or `backend` transport with `supportEfforts` and `effortWireModels`).
  - `"plugins:manage"`: `ctx.plugins.{list, onChange, install, reload, openDetails, exportPackage}` and `ctx.ui.registerMarketplacePage`.
- **`marketplaces`** (optional, requires `"plugins:manage"`): `{ "id", "title", "url", "page"? }`. Add team plugin catalogs as top-level tabs inside **Extensions**, optionally enhanced via `ctx.ui.registerMarketplacePage(marketplaceId, { mount(el) { ... } })`.
- **Secrets & Diagnostics**: Declare `"type": "secret"` in `settings` (encrypted in `ui-secrets.json`, read via `await ctx.settings.get()`, wiped on uninstall). Runtime errors and blocked calls append to `~/.kimi-code/plugin-data/<plugin-id>/diagnostics.log`.

---

## 3. Unified UI Surfaces & Runtime SDK (`activate(ctx)`)

See `references/kimi-plugin.d.ts` for the complete single-file TypeScript type definitions of `KimiPluginContext` and `KimiPluginManifest`.

### 4-Layer Session & Agent Guide

| Layer | Use it when | Calls | Scopes |
| --- | --- | --- | --- |
| **1 — Composer Handoff** | The user should review the context and press Send in the native chat (default foreground workbench handoff). | `ctx.composer.insertReference`, `ctx.session.fillDraft` | `session:write` |
| **2 — One-Call Agent Execution** | Run one hidden/background agent round and use its structured answer (summarizer, classifier, sub-task). | `ctx.session.runPrompt` (alias `ctx.session.ask`) | `session:read` + `session:write` (+ `workspace:sessions` when creating a session) |
| **3 — Fine-Grained Streaming & Turn Control** | Long-lived status monitors and mid-turn steering (never rebuild a chat client UI!). | `ctx.session.onEvent` + `sendPrompt` / `steer` / `cancel` | `session:read` + `session:write` |
| **4 — Session Lifecycle & Guarded Interactions** | Session management boards and remote approval desks. | `ctx.session.{rename, generateTitle, compact, undo, fork}`, `ctx.workspace.{forkSession, archiveSession, restoreSession, deleteSession}`, `ctx.session.{listInteractions, respondApproval, respondQuestion}` | `session:write`, `workspace:sessions`, `session:interactions` |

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
    if (chunk.type === 'message.delta') summaryNode.textContent = chunk.fullText;
  },
});
```

### UI Surfaces & Exact File Picker / Save Signatures

All UI slots (`pages`, `panels`, `sessionCards`, `marketplacePages`) mount inside a sandboxed `iframe` pre-loaded with `/_runtime/kimi-ui.css`:
- **Position ① Full Navigation Page**: `ctx.ui.registerPage({ id, title?, icon?, url?, mount(el) { ...; return cleanup; } })`, `ctx.ui.openPage(id)`, `ctx.ui.closePage(id?)`. The host `PluginPageView` renders only a borderless window-drag strip with lightweight top-right Reload / More buttons — your `.kc-page` or `.kc-workbench` merges seamlessly with the top of the pane without double headers.
- **Position ② Split Panel**: `ctx.ui.registerPanel({ id, title?, icon?, expandable?, keepAlive?, url?, mount(el, params?) { ...; return cleanup; }, onParams?(params) {} })`, `ctx.ui.openPanel(id, params?)`, `ctx.ui.closePanel(id?)`.
- **Position ③ Session Info Card**: `ctx.ui.registerSessionCard({ id, title?, order?, collapsed?, actions?, mount(el, card) { card.setSummary('26.6%', 'success'); ... } })` (host owns native `32px` collapsible header; `ResizeObserver` auto-fits up to `260px`). Pass `actions` or call `card.setActions(actions)` / `ctx.ui.sessionCard.setActions(actions)` for up to **2** monochrome header icon buttons (`{ id, icon, title, disabled?, loading?, onClick? }`, where `icon` is a host built-in glyph name, `./*.svg`, or `data:image/svg+xml` rendered via monochrome CSS mask; external URLs and bitmaps are rejected). Session card bodies default to `padding: 0 8px` — use `.kc-list-item` for interactive rows that bleed `8px` horizontally with rounded hover states.
- **Position ④ Custom Marketplace Tab**: `ctx.ui.registerMarketplacePage(marketplaceId, { mount(el) { ... } })` (requires `"plugins:manage"`).
- **Text Selection Actions & Plugin-Badged Toast (`selectionActions` + `ctx.ui.toast`)**:
  - Declare top-level `"selectionActions": [{ "id": "add-note", "title": "Add to Notes", "icon": "./icon.svg" }]` in `kimi.plugin.json` (up to **4** actions; `title` accepts a string or locale map `{ "en": "...", "zh-CN": "..." }`, `icon` accepts a built-in glyph name or `./*.svg|png|webp`). Actions render in the selection bubble across chat, file preview, diff, and terminal without eager-booting the sandbox; clicking lazily boots `main` and runs `ctx.ui.registerSelectionAction({ id, async run(payload) { ... } })` (`payload: { actionId, text, markdown, surface, source?, sessionId?, workspaceId? }`, returning a disposable `() => void`).
  - `await ctx.ui.toast(message, { variant?: 'info' | 'success' | 'error' })`: Shows a compact host toast whose trailing slot automatically renders the source plugin's `16×16` icon badge.
- **Single-File Picker & Save Dialog (Zero Permanent Workspace File Permission)**:
  - `const picked = await ctx.ui.pickFile({ accept: '.json,.md' })` -> returns `{ name: string, mimeType: string, type: string, size: number, text: string, bytes: Uint8Array } | null` (**note**: returns `bytes: Uint8Array` and `mimeType`, **never** legacy `bytesBase64`!).
  - `const result = await ctx.ui.saveFile({ fileName: 'export.png', data: bytesOrBlobOrString, mimeType: 'image/png' })` -> `{ saved: true, fileName } | { saved: false }`.
- **Built-In Split-Panel Browser Control (`ctx.ui.openBrowser`, gated by `permissions.network`)**:
  - `await ctx.ui.openBrowser(url, { tabKey?, title?, activate?, muted?, requestAudio? })`: Opens an `http://` or `https://` URL (whose origin matches approved `permissions.network`) in Kimi Code Desktop's right split-panel built-in browser (`WebContentsView`), or falls back to `openExternal(url)` on pure Web.
  - Pass `tabKey` (such as `'studio'`) to reuse and navigate the same plugin-owned browser tab instead of opening duplicate tabs (each plugin is capped at **3** concurrent built-in browser tabs and rate-limited against tab spam), `title` to set a custom tab label, and `activate: false` to open in the background (background tabs are strictly forced muted).
  - **User Consent Gate for Audio**: Tabs open muted by default (`muted: true`). Plugins cannot silently unmute browser tabs: passing `muted: false` (or `requestAudio: true`) on a foreground tab prompts the user with a native host confirmation dialog (`Allow sound` vs `Open muted`; declining opens the tab muted). Once granted, the user can revoke browser audio at any time in plugin settings or mute a tab manually from the browser toolbar, and subsequent `tabKey` reuses will not silently override a user-muted tab without re-confirmation.
- **Two Unified Storage Objects (`scope?: "global" | "workspace"`, default `"global"`)**:
  - `ctx.storage`: `get`, `set`, `delete`, `clear`, `keys`, `onChange` (`5 MB` JSON KV quota).
  - `ctx.fs`: `readText`, `writeText`, `readBytes`, `writeBytes`, `list`, `delete` (`200 MB` quota under `~/.kimi-code/plugin-data/<plugin-id>/`).
- **Theme & Locale Responsiveness (`ctx.env.onChange` + optional `./locales/`)**:
  - Add optional `"locales": "./locales"` (`locales/zh-CN.json` etc.) for static slot/setting titles, and subscribe to `ctx.env.onChange((nextEnv) => ...)` to update runtime labels without restarting the sandbox.

---

## 4. Native Minimalist Information Architecture & Official `.kc-*` Primitives (Mandatory)

Every sandbox frame loads `/_runtime/kimi-ui.css` and syncs `<html data-color-scheme="light|dark">` live. `plugin_validate` statically scans `.js/.mjs/.ts/.html/.css` and flags any `.kc-*` class that is absent from `/_runtime/kimi-ui.css` and not defined in the plugin's own `<style>` / `.css`.

### Choosing Between `.kc-page` and `.kc-workbench`

| Surface Shape | Root Primitive | Structure |
| --- | --- | --- |
| Simple settings, single catalog, or split-panel list | `.kc-page` (`max-width: 928px; margin: 0 auto; padding: 24px 24px 48px`) | `.kc-page` -> `.kc-page-header` (or `.kc-header`) + `.kc-toolbar` + `.kc-row-list` / `.kc-group` |
| Multi-module full-bleed workbench page | `.kc-workbench` (`width: 100%; height: 100dvh; display: flex; margin: 0; border-radius: 0`) | `.kc-workbench` -> `.kc-workbench-rail` (`.kc-workbench-item`*) + `.kc-workbench-main` (`.kc-workbench-header` + `.kc-workbench-body`) |

Example full-bleed `.kc-workbench` structure (no outer border-radius, no box-in-box, single hairline divider on `.kc-workbench-rail`):
```html
<div class="kc-workbench">
  <aside class="kc-workbench-rail">
    <button type="button" class="kc-workbench-item is-active">
      <span>Inbox</span>
      <span class="kc-badge">4</span>
    </button>
    <button type="button" class="kc-workbench-item">
      <span>Milestones</span>
    </button>
  </aside>
  <section class="kc-workbench-main">
    <header class="kc-workbench-header">
      <div class="kc-page-header-left">
        <h2 class="kc-page-title">Triage Inbox</h2>
        <span class="kc-page-subtitle">Updated 2m ago</span>
      </div>
      <div class="kc-page-actions">
        <button type="button" class="kc-btn">Sync</button>
        <button type="button" class="kc-btn kc-btn-primary">Send to Session</button>
      </div>
    </header>
    <div class="kc-workbench-body">
      <div class="kc-row-list">...</div>
    </div>
  </section>
</div>
```

### Three Core Minimalist Architecture Principles (Strictly Enforced)

1. **Principle ① — Borderless Hairline Rows (`.kc-row-list` / `.kc-row-grid`) and Borderless Groups (`.kc-group`); NEVER Box-in-Box Card Matrices**:
   - Separate list items purely with `1px` (`0.5px` on Retina) top hairlines (`--color-line`) on a transparent background with subtle `-8px` hover wash (`--color-fill-1`).
   - Group form/key-value rows inside borderless `--color-surface` `.kc-group` containers (`border-radius: 16px`, zero outer border) or `.kc-kv`.
2. **Principle ② — Cap Primary-View Density; Drill Down via `.kc-breadcrumb` or `.kc-modal`**:
   - Each `.kc-row` holds at most four elements: `.kc-item-icon` (`32×32`), `.kc-row-title` + `.kc-row-meta`, single-line `.kc-row-desc`, and one compact `.kc-btn` / `.kc-reveal` action. Move long details into a `.kc-breadcrumb` drill-down view or `380px` `.kc-modal`.
3. **Principle ③ — Restrained Color, Focus-Safe Updates & Exact `.kc-*` Tokens**:
   - At most **one** `.kc-btn-primary` per screen; statuses use borderless `6px` dot `.kc-status` (`.kc-status--success|--warning|--danger|--info|--muted`).
   - Never call full-page `innerHTML = ...` or `el.replaceChildren(...)` inside an `<input>` / `<textarea>` `input` handler.

### Canonical `.kc-*` Class Whitelist (Synced with `pluginKimiUiCss.ts`)
- **Single-Column Page Layout**: `.kc-page`, `.kc-page--full`, `.kc-container`
- **Full-Bleed Workbench Layout**: `.kc-workbench`, `.kc-workbench-rail`, `.kc-workbench-item`, `.kc-workbench-main`, `.kc-workbench-header`, `.kc-workbench-body`
- **Headers, Tabs & Toolbars**:
  - `.kc-header`, `.kc-page-header`, `.kc-page-header-left`, `.kc-page-title`, `.kc-page-subtitle`, `.kc-page-actions`
  - `.kc-page-tabs`, `.kc-page-tab` (`.is-active`)
  - `.kc-toolbar`, `.kc-search`, `.kc-search-icon`, `.kc-search-input`
  - `.kc-pills`, `.kc-pill` (`.is-active`), `.kc-seg`, `.kc-seg-item` (`.is-active`)
- **Lists, Rows & Grids**:
  - `.kc-section`, `.kc-section-title`, `.kc-grid`, `.kc-card`
  - `.kc-row-list`, `.kc-row-grid`
  - `.kc-row`, `.kc-row--static`, `.kc-row-main`, `.kc-item-icon`, `.kc-item-icon--lg`, `.kc-row-body`, `.kc-row-text`, `.kc-row-head`, `.kc-row-title-line`, `.kc-row-title`, `.kc-row-meta`, `.kc-row-desc`, `.kc-row-actions`, `.kc-reveal`
  - `.kc-list-item`, `.kc-list-item-icon`, `.kc-list-item-label`, `.kc-list-item-meta`, `.kc-list-item-action` (compact `sessionCard` list rows that bleed `8px` horizontally with rounded hover states)
- **Drill-Down Details, Prose, Key-Value & Controls**:
  - `.kc-breadcrumb`, `.kc-breadcrumb-back`, `.kc-breadcrumb-sep`, `.kc-breadcrumb-current`
  - `.kc-detail-hero`, `.kc-detail-identity`, `.kc-detail-title-line`, `.kc-detail-title`, `.kc-detail-tagline`, `.kc-detail-content`, `.kc-detail-section`, `.kc-detail-section-title`, `.kc-detail-text`
  - `.kc-prose`, `.kc-kv`, `.kc-kv-row`, `.kc-kv-key`, `.kc-kv-value`
  - `.kc-group`, `.kc-group-row`
  - `.kc-status`, `.kc-status-dot`, `.kc-status--success`, `.kc-status--warning`, `.kc-status--danger`, `.kc-status--info`, `.kc-status--muted`
  - `.kc-tag`, `.kc-badge`, `.kc-badge-info` / `.kc-badge--info`, `.kc-badge-success` / `.kc-badge--success`, `.kc-badge-warning` / `.kc-badge--warning`, `.kc-badge-danger` / `.kc-badge--danger`
  - `.kc-btn`, `.kc-btn--md`, `.kc-btn-outline`, `.kc-btn-primary`, `.kc-btn-ghost`, `.kc-btn-danger`
  - `.kc-input`, `.kc-select`, `.kc-textarea`, `.kc-table`, `.kc-modal-backdrop`, `.kc-modal`, `.kc-modal-head`, `.kc-modal-title`, `.kc-modal-foot`, `.kc-empty`

### Four Visual Prohibitions
1. **No Hardcoded Light/Dark Hex Colors**: Always use `--color-*` semantic tokens (`--color-bg`, `--color-surface`, `--color-text`, `--color-text-muted`, `--color-text-faint`, `--color-line`, `--color-border`, `--color-fill-1`, `--color-accent`, etc.).
2. **No Knockoff Chat UIs, Box-in-Box Borders, Neon Gradients, or Colored Pill Walls**.
3. **No Jittery Proportional Numbers or External Web Fonts**: Use `font-variant-numeric: tabular-nums` and `--font-ui` / `--font-mono`.
4. **No Blocking Browser Dialogs**: Never call `window.alert()`, `window.confirm()`, or `window.prompt()`; use `.kc-modal` and open external URLs via `ctx.openExternal(url)`.

---

## 5. Three End-to-End Golden Templates

### Template 1: `kimi-code-team-catalog` — Focus-Safe Minimalist Catalog Page (`.kc-page-tabs` + `.kc-row-grid` + `.kc-breadcrumb` Drill-Down) & Unified `sessionCard`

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
          list.className = 'kc-row-list';
          for (const item of installed.slice(0, 4)) {
            const row = document.createElement('div');
            row.className = 'kc-row';
            const title = document.createElement('span');
            title.className = 'kc-row-title';
            title.textContent = item.displayName;
            const status = document.createElement('span');
            status.className = 'kc-status ' + (item.enabled ? 'kc-status--success' : 'kc-status--muted');
            status.textContent = item.version || (item.enabled ? 'On' : 'Off');
            row.append(title, status);
            list.append(row);
          }

          const openBtn = document.createElement('button');
          openBtn.type = 'button';
          openBtn.className = 'kc-btn';
          openBtn.textContent = 'Browse Catalog';
          openBtn.addEventListener('click', () => {
            void ctx.ui.openPage('catalog');
          });
          el.replaceChildren(list, openBtn);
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
            const kv = document.createElement('dl');
            kv.className = 'kc-kv';
            const dt = document.createElement('dt');
            dt.textContent = 'Archive URL';
            const dd = document.createElement('dd');
            dd.textContent = selectedItem.source;
            kv.append(dt, dd);
            row.append(kv);
            group.append(row);
            metaSec.append(metaTitle, group);

            content.append(introSec, metaSec);
            page.append(crumb, hero, content);
            el.replaceChildren(page);
            return;
          }

          const header = document.createElement('div');
          header.className = 'kc-page-header';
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

          const actions = document.createElement('div');
          actions.className = 'kc-page-actions';
          const addBtn = document.createElement('button');
          addBtn.type = 'button';
          addBtn.className = 'kc-btn';
          addBtn.textContent = '+ Add .zip URL';
          addBtn.addEventListener('click', () => {
            customModalOpen = true;
            void render();
          });
          actions.append(addBtn);
          header.append(tabs, actions);

          const toolbar = document.createElement('div');
          toolbar.className = 'kc-toolbar';
          const searchWrap = document.createElement('label');
          searchWrap.className = 'kc-search';
          const searchInput = document.createElement('input');
          searchInput.className = 'kc-search-input';
          searchInput.type = 'text';
          searchInput.placeholder = 'Search extensions...';
          searchInput.value = query;
          searchWrap.append(searchInput);
          toolbar.append(searchWrap);

          const resultsHost = document.createElement('div');

          const renderResults = () => {
            resultsHost.replaceChildren();
            const q = query.trim().toLowerCase();
            if (topTab === 'discover') {
              const filtered = CURATED_ITEMS.filter(
                (item) =>
                  (category === 'all' || item.category === category) &&
                  (!q || item.name.toLowerCase().includes(q) || item.tagline.toLowerCase().includes(q))
              );
              if (filtered.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'kc-empty';
                empty.textContent = 'No matching extensions.';
                resultsHost.append(empty);
                return;
              }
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

                const rowActions = document.createElement('div');
                rowActions.className = 'kc-row-actions';
                if (isInstalled) {
                  const state = document.createElement('span');
                  state.className = 'kc-status kc-status--success';
                  state.textContent = 'Installed';
                  rowActions.append(state);
                } else {
                  const btn = document.createElement('button');
                  btn.type = 'button';
                  btn.className = 'kc-btn';
                  btn.disabled = busyId === item.id;
                  btn.textContent = busyId === item.id ? 'Installing...' : 'Install';
                  btn.addEventListener('click', async () => {
                    busyId = item.id;
                    renderResults();
                    try {
                      await ctx.plugins.install({ source: item.source });
                    } finally {
                      busyId = null;
                      await render();
                    }
                  });
                  rowActions.append(btn);
                }

                row.append(main, rowActions);
                grid.append(row);
              }
              resultsHost.append(grid);
            } else {
              const visibleInstalled = installed.filter(
                (item) => !q || item.displayName.toLowerCase().includes(q)
              );
              const list = document.createElement('div');
              list.className = 'kc-row-list';
              for (const item of visibleInstalled) {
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
                desc.textContent = item.sourceKind || '';
                body.append(head, desc);
                main.append(icon, body);

                const rowActions = document.createElement('div');
                rowActions.className = 'kc-row-actions';
                const status = document.createElement('span');
                status.className = 'kc-status ' + (item.enabled ? 'kc-status--success' : 'kc-status--muted');
                status.textContent = item.enabled ? 'Enabled' : 'Disabled';
                rowActions.append(status);
                row.append(main, rowActions);
                list.append(row);
              }
              resultsHost.append(list);
            }
          };

          searchInput.addEventListener('input', (e) => {
            query = e.target.value;
            renderResults();
          });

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
          }

          renderResults();
          page.append(resultsHost);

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
          header.className = 'kc-page-header';
          const h3 = document.createElement('h3');
          h3.className = 'kc-page-title';
          h3.textContent = 'Spec Library';
          const importBtn = document.createElement('button');
          importBtn.type = 'button';
          importBtn.className = 'kc-btn';
          importBtn.textContent = 'Import File';
          importBtn.addEventListener('click', async () => {
            const file = await ctx.ui.pickFile({ accept: '.md,.txt,.json' });
            if (!file) return;
            const id = file.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
            const text = new TextDecoder().decode(file.bytes);
            const next = {
              ...(await loadSpecs()),
              [id]: { name: file.name, mimeType: file.mimeType, size: file.size, text: text.slice(0, 16384) }
            };
            await saveSpecs(next);
            await ctx.fs.writeBytes(`specs/${id}.bin`, file.bytes, { scope: 'workspace' });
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
        header.className = 'kc-page-header';
        const title = document.createElement('h3');
        title.className = 'kc-page-title';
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
