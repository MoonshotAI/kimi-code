# `kimi acp` Subcommand

`kimi acp` switches Kimi Code CLI to **ACP (Agent Client Protocol)** mode: it communicates with an ACP client (such as Zed, JetBrains AI Chat, etc.) via JSON-RPC over stdin/stdout, letting the IDE directly drive kimi's sessions, prompts, and tool calls.

```sh
kimi acp
```

Once started, the command prints no banner and immediately waits for the ACP client to send an `initialize` request on stdin. Logs are written to stderr (as well as the diagnostic log under `~/.kimi-code/logs/`), so the ACP channel itself stays clean.

To choose the agent or the Skills directories for every new session, put the global options before `acp`:

```sh
kimi --agent-file ~/agents/reviewer.md --skills-dir ~/team-skills acp
```

A relative `--agent-file` path resolves against the directory the editor starts `kimi` in. A relative `--skills-dir` path resolves against the root of the Git repository that contains that directory, or against the directory itself outside a repository. Prefer absolute paths. `--agent` and `--agent-file` apply to sessions created with `session/new`; loaded, resumed and forked sessions keep the agent they were created with. If the agent file cannot be read or is invalid, the command prints the error and exits with code `1`.

The command exits when the client closes stdin. On `SIGINT`, `SIGTERM` or `SIGHUP` it closes its sessions and the MCP servers and commands it started, then exits with code `128` plus the signal number, for example `143` for `SIGTERM`, within 8 seconds. A second signal exits at once, still stopping those processes.

A prompt ends when the agent stops working on it: if a background task finishes while the agent still works, the rest of the work belongs to the same `session/prompt`.

When Kimi starts a turn on its own — to report a completed background task, to continue after a `Stop` hook blocks, or to run a scheduled task — `kimi acp` sends the reply and tool calls to the IDE through `session/update`, even after the previous `session/prompt` has ended. A new prompt sent while that turn is running waits for it to end and is then answered; while a [goal](../guides/interaction.md#goal-mode) is active, the prompt runs after the current turn and the goal continues afterwards. A skill command sent at that time receives `turn.agent_busy` instead and can be retried when the turn is complete, and so does a second prompt sent before the first one is answered. `session/cancel` stops that turn and the waiting prompt. If the context is being compacted automatically after an answer, a new message waits for the compaction to finish, and `session/cancel` stops the compaction.

When the agent completes a goal or gets blocked, the editor receives a summary or an explanation of the blocker through `session/update`. Keep listening for updates on that session after `end_turn`. No extra client capability is required.

::: tip Who calls this?
You typically do not need to run `kimi acp` manually — this command is the subprocess entry point for IDEs. For IDE-side configuration, see [Using in IDEs](../customization/ides.md).
:::

## Capability matrix

The table below lists the capabilities declared by the ACP server. The `agentCapabilities` field is returned in full in the `initialize` response, so the IDE can adjust its UI accordingly.

| Capability | Value | Description |
| --- | --- | --- |
| `loadSession` | `true` | Supports `session/load` to resume an existing session, replaying history on load |
| `promptCapabilities.image` | `true` | Supports ACP `image` content blocks (base64 + mimeType) |
| `promptCapabilities.audio` | `false` | Audio prompts not yet supported |
| `promptCapabilities.embeddedContext` | `true` | Client may send `resource`/`resource_link` embedded resource blocks; text content is injected into the prompt as `<resource uri="...">...</resource>`, and `session/load` replays it as the original resource block (a `file:` link replays as path text); blob resources are dropped, and the user is told which attachments did not reach the model |
| `sessionCapabilities.list` | `{}` | Supports `session/list` to enumerate the sessions created in ACP editors |
| `sessionCapabilities.resume` | `{}` | Supports `session/resume` to reattach to a session without history replay |
| `sessionCapabilities.close` | `{}` | Supports `session/close` to tear down a live session |
| `sessionCapabilities.delete` | `{}` | Supports `session/delete` to permanently remove a session |
| `sessionCapabilities.fork` | `{}` | Supports `session/fork` to branch an existing session |
| `sessionCapabilities.additionalDirectories` | `{}` | Per-session extra working directories; `session/new`, `session/load`, `session/resume`, and `session/fork` open exactly the directories listed in the request. Paths must be absolute and exist, otherwise `invalidParams (-32602)` is returned |
| `mcpCapabilities.http` | `true` | Forwards HTTP MCP services configured by the IDE |
| `mcpCapabilities.sse` | `true` | Forwards legacy SSE MCP services configured by the IDE |
| `auth.logout` | `{}` | Supports ACP `logout` to drop the managed provider's token |

## ACP method coverage

With `@agentclientprotocol/sdk@1.x`, the ACP method set is organized by namespace: `core` and `session` cover the main agent flow, while `providers`, `nes` (inline-edit prediction), and `document` (buffer sync) are optional extension surfaces. On the client side, reverse-RPC methods are grouped under `session`, `fs`, `terminal`, and `elicitation`.

**Summary: the ACP server implements the full core (3/3) and session (11/11) agent-side surface, 10/11 client reverse-RPC methods, and the `session/set_model` and `_session/steering` extensions. Not implemented: `providers/*`, `nes/*`, `document/*`, and `elicitation/complete` — requests for them return `methodNotFound`.**

### Core agent-side — IDE → agent (3 / 3)

| Method | Implemented | Description |
| --- | --- | --- |
| `initialize` | Yes | Version negotiation; returns `agentInfo: { name: 'Kimi Code CLI', version }`, capability matrix, top-level `_meta.steering.supported: true`, and `authMethods` (first-class `type:'terminal'` plus the legacy `_meta['terminal-auth']` fallback) |
| `authenticate` | Yes | Validates `method_id='login'`; returns `authRequired (-32000)` if the token is missing, with the reason in the message when the config file cannot be read, the API key's environment variable is not set, or no usable model is configured; `invalidParams (-32602)` for an unknown ID |
| `logout` | Yes | Drops the managed provider's token; subsequent gated calls return `auth_required` again |

### Session agent-side — IDE → agent (11 / 11)

`session/load`, `session/resume`, and `session/fork` return `resourceNotFound (-32002)` with the ID in `data.sessionId` when the session does not exist, or when its project was removed and cannot be restored. `session/prompt`, `session/set_mode`, `session/set_config_option`, `session/set_model`, and `_session/steering` return the same error when the session is not open on this connection.

| Method | Implemented | Description |
| --- | --- | --- |
| `session/new` | Yes | Accepts `cwd` / `mcpServers` / `additionalDirectories`; returns `sessionId` + `configOptions[]` + `modes`. A `cwd` that is not an absolute path to an existing directory returns `invalidParams (-32602)` |
| `session/load` | Yes | Restores a session from disk with the request's `additionalDirectories` and replays its history via `session/update` before responding (including pre-compaction messages, images, edit diffs, and the current to-do list). `cwd` must match `session/list`; stop an active turn before loading |
| `session/resume` | Yes | Lightweight sibling of `session/load`; takes `additionalDirectories` the same way and skips history replay. `cwd` is checked the same way |
| `session/list` | Yes | Enumerates the sessions on disk that were created in ACP editors, and sessions from older versions that did not record where they were created. Sessions created in the terminal, Web, Desktop or the VS Code extension are not included, unless they were opened in an ACP editor and sent a message there. Filterable by `cwd`, where a path and the symbolic links to it count as the same directory; sessions with saved extra directories return them as `additionalDirectories` |
| `session/fork` | Yes | Branches a source session; opens the `additionalDirectories` in the request and does not inherit those of the source. `cwd` / `mcpServers` on the request are ignored. A session cannot be forked while it is being compacted: the request returns `-32600` with the reason as the message |
| `session/close` | Yes | Best-effort teardown: cancels any in-flight turn (unfinished tool cards end as `failed`, an open question is withdrawn), disposes per-session resources, and closes the live session; while the session is still loading, it closes once the load ends; an unknown id is not an error |
| `session/delete` | Yes | Permanently removes a session and its persisted data. Subsequent `session/list` calls omit the deleted session. Deleting an unknown ID succeeds. If the session still exists but cannot be deleted because its project was removed and cannot be restored, it returns `invalidParams (-32602)`. If the session is no longer recognized but its folder is still on disk, for example after a delete that failed partway, it returns `-32603` with the location of the folder in the message, and the folder has to be deleted by hand. |
| `session/prompt` | Yes | Accepts `text` / `image` / `resource` / `resource_link` blocks and streams `agent_message_chunk`. Failures after the turn starts return a JSON-RPC error (`authRequired (-32000)` for auth, otherwise `-32603`); content filtering ends with `refusal`, output limits with `max_tokens`, and cancellation with `cancelled`. See below for `/compact` and `/undo` |
| `session/cancel` | Yes | Interrupts the current turn (a JSON-RPC `$/cancel_request` for a prompt lands in the same cancel path) |
| `session/set_mode` | Yes | Validates `modeId`; the same underlying mode switch as `set_config_option({configId:'mode'})` |
| `session/set_config_option` | Yes | Unified model / thinking / mode picker dispatcher. An unknown value returns `invalidParams (-32602)`. Switching to another model sets the thinking level a new session on that model would start with. Models and modes that the organization's managed policy does not allow are not listed. Plan is always listed; when the policy does not allow manual approvals, choosing it keeps the session's current permission mode, so shell commands and MCP tools can run without asking while the agent plans |

- `/compact` returns only once compaction finishes, fails, or is cancelled; `session/cancel` stops it.
- `/undo [<count>]` withdraws the last (or last `<count>`) messages and everything after them, restoring the to-do list and Plan mode (files, goals, scheduled tasks, and running commands are untouched). Messages from before the latest compaction cannot be withdrawn. ACP cannot remove messages already shown by the client—they disappear after reloading the session.

`kimi acp` refreshes the model lists of your providers in the background at startup, without delaying session creation. When this refresh changes a list, open sessions receive a `config_option_update`. To turn it off, set `refresh_on_start = false` under `[model_catalog]` in `config.toml`, or set the environment variable `KIMI_CODE_MODEL_CATALOG_REFRESH_ON_START=0`.

When a session's model is no longer available, `kimi acp` tells you which model is missing and marks it as unavailable in the model picker. It does not switch to another model: messages fail until you choose one. If your default model is no longer available, a new session opens without a model and asks you to choose one. If the provider names a replacement when it removes your default model, open sessions using that model move to the replacement and `kimi acp` tells you which one. If your organization's policy blocks the model or permission mode of a session, opening it switches to an allowed one, and `kimi acp` tells you that too.

In the mode picker, Auto (`auto`) can approve sensitive operations automatically and honors explicit deny rules. YOLO (`yolo`) automatically approves routine operations and can still prompt for sensitive actions.

Sessions created or restored with Plan mode active report Plan in both mode pickers. Approving a plan or choosing Reject and Exit updates the pickers to the effective permission mode.

### Client-side reverse-RPC — agent → IDE (10 / 11)

| Method | Implemented | Description |
| --- | --- | --- |
| `session/update` | Yes | Streams `agent_message_chunk` / `tool_call*` / `plan` / `config_option_update` / `available_commands_update`; `user_message_chunk` / `agent_message_chunk` / `agent_thought_chunk` carry stable `messageId` values. Retry progress is sent as a warning `notice` when the client advertises `clientCapabilities.session.notices`; other clients receive the same status in an `agent_message_chunk`. The reason a `UserPromptSubmit` hook blocks a prompt and the one-time warning about a hook that cannot run are sent the same way. None of these updates is added to model history |
| `session/request_permission` | Yes | Shared channel for tool approvals and questions. Bash approvals include the complete command and working directory, file writes the content, and MCP calls the arguments. When a subagent asks, `toolCall.content` includes a `sub agent · <description>` line that names it, and the card's status is updated when the call ends. Resolved absolute file targets appear in `toolCall.locations` |
| `fs/read_text_file` | Yes | Engine file reads are routed to the client when it advertises `fsCapabilities`. A file the client reports as not found is read from disk. Kimi's own session files, such as the plan, are always read from and written to disk |
| `fs/write_text_file` | Yes | Engine file writes are routed to the client |
| `terminal/create` · `output` · `release` · `kill` · `wait_for_exit` | Yes | Shell executions reverse-RPC to the client when it advertises `clientCapabilities.terminal`. Otherwise the command runs locally, and what it has printed so far is sent as `tool_call_update` text content while it runs. A terminal is released after the last `tool_call_update` that shows it |
| `elicitation/create` | Yes | Uses the native form when the client advertises `elicitation.form` (each question gets an optional `q<n>_other` free-text field); otherwise falls back to single-choice prompts via `session/request_permission` |
| `elicitation/complete` | No | |

When a session approval covers a pending tool request, Kimi Code sends `$/cancel_request` so the editor can dismiss that request. If you stop the turn, the editor still needs to answer pending permission requests with `cancelled`.

If the editor returns an error or an unrecognized option during tool approval, Kimi Code reports an approval failure. It skips the tool and saves no session permission. The [PermissionResult hook](../customization/hooks.md) receives `decision: "error"`. If plan approval fails, the turn ends and Plan mode stays active.

### Extension methods

| Method | Implemented | Description |
| --- | --- | --- |
| `session/set_model` | Yes | Carried over from the ACP 0.23 unstable surface as an extension method; equivalent to `set_config_option({configId:'model'})` |
| `_session/steering` | Yes | Injects a follow-up message into a running turn (equivalent to `Ctrl+S` steering in the TUI). Accepts `{ sessionId, prompt }` and returns `{ outcome: 'injected' }` when a turn is running, keeping the original `session/prompt` pending until the turn including the steered input finishes. When no turn is running, or only a turn the agent started on its own, returns `{ outcome: 'promptRequired', reason: 'noRunningTurn' }` without consuming the input, so the client can submit it via `session/prompt` |

All methods not listed above return `methodNotFound`.

## MCP forwarding

When an ACP client provides `mcpServers` in `session/new`, `session/load`, or `session/resume`, the ACP server performs the following conversions:

- `http` → kimi's `transport: 'http'` configuration
- `stdio` → kimi's `transport: 'stdio'` configuration
- `sse` → kimi's `transport: 'sse'` configuration
- `acp` → discarded with a warn log entry

Loading or resuming a session that is still open replaces the servers the client gave earlier with the new list: added servers connect, servers missing from the list disconnect, and unchanged ones stay connected. The servers from `mcp.json` and plugins are not affected. How the model learns about the added tools is described in [Runtime changes](../customization/mcp.md); a model without dynamic tool loading needs a new session to call them.

When an MCP server fails to start, or disconnects and is not back within 10 seconds, the editor shows a warning with the server name. Servers that fail to start within a second of each other share one warning. Each server is reported once while the session stays open; loading it again with `session/load` repeats the warning. Run `/mcp` to see the status of every server and why it failed.

## Next steps

- [Using in IDEs](../customization/ides.md) — Zed / JetBrains configuration steps and troubleshooting
- [`kimi` Command Reference](./kimi-command.md) — Complete subcommand list
