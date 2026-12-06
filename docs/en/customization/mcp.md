# Model Context Protocol

[Model Context Protocol (MCP)](https://modelcontextprotocol.io/) is an open protocol that lets models safely call tools exposed by external processes or services: reading GitHub issues, querying databases, or operating the local file system. Kimi Code CLI acts as an MCP client to connect these external tools and exposes them to the Agent alongside built-in tools (`Read`, `Bash`, `Grep`, etc.) with no behavioral difference.

MCP tool results can include text (`content`) and structured data (`structuredContent`). Kimi Code CLI makes both available to the agent and omits the structured copy only when it can confirm that a text block already contains the same complete JSON value. Text summaries and media do not replace structured records.

Kimi Code CLI preserves embedded MCP attachments that cannot be delivered directly because of format or size limits. Embedded images, audio, and video are saved even when they can be delivered unchanged, because provider conversion or later history reduction may omit them. Session-attachment readers remain available without workspace filesystem access when the model supports the corresponding content. Originals are retained in the session's media storage instead of an evictable image cache. Saved originals, including images preserved during compression, have absolute paths and stable `kimi-file://` references. Pass a reference as the `path` to `Read`; bytes are read from the current session's storage even when the workspace runtime cannot access it. Pagination keeps the reference, including after a fork. For binary formats that `Read` cannot open, its error includes a server-local path when available; an external converter must have access to that filesystem. Text attachments such as CSV, HTML, JSON, and plain SVG use readable extensions.

For providers that support image uploads and file references, later model requests can reuse a new MCP tool image after its first upload.

Attachment paths and compression details share the tool-output budget. Large lists are saved to a text file, with a short pointer that remains visible when accompanying text is shortened; the agent can pass the list’s `kimi-file://` reference to `Read` and page through it. Canceling the tool stops subsequent attachment processing and signals active writes. If decoding or saving fails, the result explicitly reports that the original could not be preserved while retaining other usable output. Resource links are not automatically downloaded.

## Connection Methods

Kimi Code CLI supports three MCP server connection methods:

- **stdio**: The CLI starts the local MCP server as a child process and communicates via standard input/output. Suitable for local command-line tools.
- **HTTP**: The CLI connects to an already-running HTTP endpoint. Suitable for remote services or processes that need to run persistently.
- **SSE**: The CLI connects to a legacy HTTP+SSE endpoint (Server-Sent Events, a streaming HTTP mechanism). Prefer HTTP for new MCP servers, but use `transport: "sse"` when a service still exposes only the older SSE transport.

## Configuration

MCP server configuration is written in `mcp.json`, at three levels:

- **User level**: `~/.kimi-code/mcp.json` (or `$KIMI_CODE_HOME/mcp.json`), shared across projects
- **Project root level**: `.mcp.json` at the project root (the nearest directory containing `.git`, searching upward from the working directory), shared by everyone working in that repository; stdio entries run with the project root as their working directory
- **Project level**: `.kimi-code/mcp.json` in the working directory, effective only for the current repository

Entries with the same name are overridden in the order user → project root → project, so the project-level entry wins. An entry in a higher-priority file without `transport` may set only `enabled`, `deferred`, `enabledTools`, or `disabledTools` to adjust or disable a same-named lower-priority server without repeating its connection settings; for example, `{ "enabled": false }` disables that server for the current project. Including any connection or credential field (such as `command`, `url`, `env`, or `headers`) in such a partial entry is rejected as invalid configuration.

Disabled servers and lower-priority servers shadowed by a same-named higher-priority entry never start a process or connect. Sessions in the same project share underlying MCP connections, and a shared connection closes only after the last session using it exits.

Run `/mcp-config` in the TUI to interactively add, edit, or delete servers without manually editing the JSON file. Run `/mcp` to view the connection status of all current servers.

Deleting a server from the configuration does not interrupt open sessions: the server stays listed in `/mcp` as `removed`, its tools remain visible there, and calls to them fail with a removal notice, while new sessions do not register the tools at all. Conversely, a server added mid-session by editing `mcp.json` or installing a plugin is not registered in already-open sessions; it only joins sessions created later.

When Kimi Code finds project-level MCP servers in an untrusted folder, the workspace trust prompt shows how many MCP servers are waiting to start and the paths of the configuration files they come from. The prompt offers `Trust and continue` and `Exit`; choosing `Trust and continue` enables the project-level MCP servers for that workspace.

Headless runs (for example `kimi -p` in CI) cannot show the trust prompt, so project-level MCP servers stay disabled there unless the workspace is already trusted. Set [`KIMI_CODE_TRUST_WORKSPACE`](../configuration/env-vars.md#runtime-switches) to `1` to trust the workspace for that process. To disable workspace trust globally and load project-level MCP servers without confirmation, set [`[workspace] require_trust = false`](../configuration/config-files.md#workspace-trust) in `config.toml`; use that setting only when every workspace is already trusted.

Structure of `mcp.json`:

```json
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"]
    },
    "linear": {
      "url": "https://mcp.linear.app/mcp"
    },
    "legacy-events": {
      "transport": "sse",
      "url": "https://mcp.example.com/sse"
    }
  }
}
```

Entries with a `command` field are stdio servers; entries with a `url` field and no `transport` are HTTP servers. For legacy SSE servers, set `transport` to `"sse"` explicitly.

Optional fields:

| Field | Type | Applies to | Description |
| --- | --- | --- | --- |
| `env` | `Record<string, string>` | stdio | Environment variables injected into the child process |
| `cwd` | `string` | stdio | Working directory for the child process |
| `headers` | `Record<string, string>` | HTTP, SSE | Static request headers appended to every request |
| `bearerTokenEnvVar` | `string` | HTTP, SSE | Name of an environment variable that contains a bearer token |
| `enabled` | `boolean` | All | Set to `false` to disable this server |
| `deferred` | `boolean` | All | Set to `false` to put this server's tools directly into the model's top-level tool list. Defaults to the global `default_deferred` value (`true` when unset, i.e. load on demand); an explicit field also overrides the 24-tool auto-defer threshold. Prerequisites and behavior: [Loading tools on demand](#loading-tools-on-demand) |
| `startupTimeoutMs` | `number` | All | Connection timeout from `1` to `2147483647` milliseconds; default `30000` |
| `toolTimeoutMs` | `number` | All | Timeout from `1` to `2147483647` milliseconds for a single tool call |
| `enabledTools` | `string[]` | All | Tool allowlist |
| `disabledTools` | `string[]` | All | Tool blocklist |

You do not have to set the connection timeout or the single tool-call timeout per server: `[mcp] startup_timeout_ms` / `[mcp] tool_timeout_ms` in `config.toml` or the `KIMI_MCP_STARTUP_TIMEOUT_MS` / `KIMI_MCP_TOOL_TIMEOUT_MS` environment variables change the global defaults. Precedence is: per-server field > environment variable > `config.toml` > built-in default. See [Configuration files](../configuration/config-files.md#mcp).

Session initialization waits at most `[mcp] startup_wait_ms` (default `2000` milliseconds, adjustable via `config.toml` or `KIMI_MCP_STARTUP_WAIT_MS`; `0` skips waiting) for initial MCP discovery, then freezes the session's tool baseline with the tools already available. Servers still starting keep connecting in the background up to their `startupTimeoutMs` (default 30 seconds) without being terminated at the 2-second mark. Once a slow server connects, its tools are announced to the model: models that support dynamic tool loading can load and call them in subsequent steps, while models without dynamic tool loading do not receive them in the top-level tool list for the current session. Increase `[mcp] startup_wait_ms` if those models need a slow server's tools from the first request.

HTTP and SSE servers that fail to connect at startup, as well as any server whose established connection drops unexpectedly, reconnect automatically with exponential backoff (the wait between attempts doubles each time): the first retry happens after `[mcp] reconnect_initial_delay_ms` (default `5000`) and the wait never exceeds `[mcp] reconnect_max_delay_ms` (default `300000`), adjustable via `config.toml` or the `KIMI_MCP_RECONNECT_INITIAL_DELAY_MS` / `KIMI_MCP_RECONNECT_MAX_DELAY_MS` environment variables. The wait starts over from the first delay only after a connection stays up for 60 seconds, so a server that drops soon after connecting keeps backing off. On macOS and Linux, when a stdio server disconnects, its process and any child processes left in its process group are stopped before a new one is started. A stdio server that fails its initial startup (including timing out) stays `failed` without background retries because each attempt starts a fresh child process; start a new session or restart `kimi-code` once the underlying issue is resolved. Permanent failures — an unknown command, an invalid configuration, a missing runtime or process capability, or rejected static credentials — are never retried automatically. Session-scoped ephemeral servers are not retried either.

HTTP and SSE servers support providing static credentials via `headers` or `bearerTokenEnvVar`. When OAuth is needed, run `/mcp-config login <server-name>` to complete browser-based authorization.

In a local chat, approving an MCP authentication tool lets the tool run; you still need to authorize access on the provider's website. The desktop app tries to open your browser. In the web UI, choose **Open authorization page** in the chat. If the browser does not open or you close the tab, use the same button to continue without sending another message.

Plugins can also declare MCP servers in their manifest. Servers declared by a plugin are enabled by default and can be disabled or re-enabled in `/plugins`: disabling or removing one makes calls from open sessions fail with a removal notice, while adding or enabling a server only takes effect in sessions created afterwards. See [Plugins](./plugins.md#mcp-servers-in-plugins) for details.

::: warning Note
stdio entries in a project-level `.mcp.json` or `.kimi-code/mcp.json` execute local commands when a session starts. Only enable these in repositories you trust.
:::

## Loading tools on demand

By default, every MCP server's tools are deferred: on models that support dynamic loading, their names are announced without occupying the top-level tool list until the model loads them. Marking a server as deferred controls how its schemas are disclosed. With dynamic loading, the ToolSelect resolver removes deferred entries from the resolved top-level tool list and turns the baseline deferred names into an initial reminder; later additions and removals — including tools from servers that finish connecting after session startup — are announced as deltas. The built-in `select_tools` tool loads selected schemas into system messages. Models without dynamic loading ignore the `deferred` distinction for the frozen session baseline and receive its MCP tools as ordinary inline declarations. Deferred MCP tools discovered after the baseline is frozen — whether from a server that finishes connecting after `startup_wait_ms` or from a `tools/list_changed` notification — are only announced in a reminder and are not added to the top-level tool list, so the prompt cache prefix stays intact; start a new session (or increase `[mcp] startup_wait_ms`) to call them directly on these models. The final encoder does not independently drop tools solely because of this flag; duplicate declarations prefer the top-level list. When dynamic loading is available, a server with 24 or more enabled tools is deferred automatically unless it sets `deferred: false`; set `deferred: false` to keep its tools inline. The threshold defaults to 24; change it with `[mcp] auto_defer_tool_threshold` in `config.toml` or `KIMI_MCP_AUTO_DEFER_TOOL_THRESHOLD`, and set `0` to disable auto-defer.

When a deferred tool is replaced by a newer schema with the same name, one announcement marks the old version as removed and the new version as added. The model must call `select_tools` again to load the current schema before calling that tool; calls made before this reload are rejected with guidance to reselect it. Kimi Chat Completions sends the old declaration, an unload message, and the new declaration in order so the backend does not receive an unresolved duplicate declaration. Same-name updates to inline tools remain pinned to the original schema for the current session and do not enter this reload flow.

Loading tools on demand takes effect when the current model declares the `dynamically_loaded_tools` capability: official models declare it automatically; for other models, add it to `capabilities` in `config.toml` — see [Configuration files](../configuration/config-files.md#models).

To put a specific server's tools directly into the top-level tool list (including tools discovered during initial session startup), set `deferred: false` on the server entry in `mcp.json`:

```json
{
  "mcpServers": {
    "github": {
      "url": "https://mcp.example.com/mcp",
      "deferred": false
    }
  }
}
```

Servers without `deferred` take the global default (`true` unless changed). A server with 24 or more enabled tools is deferred automatically while dynamic loading is available unless it sets `deferred: false`; an explicit `deferred` field always wins. The authentication tool exposed by an OAuth server before authorization completes follows the same field.

When a deferred catalog contains at least 20 loadable tools, the model receives a ranked shortlist of up to ten relevant tools for the current request instead of the full manifest. It can call `select_tools` with a `query` to search the remaining tools by capability; search results are candidates only, and exact names must be loaded before use. The shortlist is recomputed for each turn, and older shortlists are dropped from the request history.

## Compacting tool schemas

Verbose tool descriptions can dominate the prompt even after loading tools on demand. Set `compact_tool_schemas = true` under `[mcp]` in `config.toml` to trim MCP parameter descriptions to their first sentence and drop schema `title` and `examples` fields before tools enter the prompt. Parameter types, required fields, enums, and other constraints are preserved, and top-level tool descriptions are unchanged. The setting is off by default; measure tool-call accuracy for your servers before enabling it in production.

To disable deferred loading globally and restore top-level inline tools for every server, set `default_deferred = false` under `[mcp]` in `config.toml` — see [Configuration files](../configuration/config-files.md#mcp). The per-server field always wins over the global default. The value is captured when a server connects, so changing it later does not reshape tools in a running session — reconnect the server or restart the process to apply it.

## Tool Naming and Permissions

MCP tools are named in the format `mcp__<server>__<tool>`, for example `mcp__github__create_issue`. Permission rules support `*` and `**` wildcards, for example `mcp__github__*` matches all tools under that server. MCP tool parameters are not included in permission matching.

Calls that do not match any permission rule trigger an approval request. Selecting "Approve for this session" in the approval dialog automatically allows subsequent calls of the same kind within the current session.

You can also pre-configure permanent rules in `[[permission.rules]]` in `config.toml`:

```toml
[[permission.rules]]
decision = "allow"
pattern = "mcp__github__*"

[[permission.rules]]
decision = "deny"
pattern = "mcp__filesystem__write_file"
```

For the full permission rule syntax, see [Configuration files](../configuration/config-files.md#permission).

## Security

When connecting to external MCP servers, be aware of:

- Only connect to servers from trusted sources
- Verify that tool names and parameters look reasonable in approval requests
- Keep manual approval for high-risk tools (file writes, command execution, etc.); avoid using `mcp__*` wildcards to allow all tools at once

::: warning Note
In [Ask When Needed mode](../guides/interaction.md#the-three-permission-modes), MCP tool calls are automatically approved. Only use this mode when you fully trust the MCP servers you have connected.
:::

## Next steps

- [Plugins](./plugins.md) — Declare MCP servers in a plugin manifest to package and distribute them together
- [Configuration files](../configuration/config-files.md#permission) — Full field reference for permission rules
