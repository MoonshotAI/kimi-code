# Hooks

Hooks are an automatic trigger mechanism: you tell Kimi Code CLI in advance "whenever X happens, run this script." The script runs on your local machine, and you can put any logic inside it. This stays true when a session is bound to a [remote environment](../guides/remote-environment.md): hooks always execute on the machine running Kimi Code, so in a remote session they observe local files and processes, not the target's. Typical use cases:

- **Security interception**: Before the Agent executes a shell command, check whether it contains dangerous operations (such as `rm -rf`) and block execution if so
- **Desktop notifications**: When a background task completes, pop up a system notification to bring you back to review the results
- **Automatic checks**: Each time the user submits a message, automatically append some background information to the context (such as the current Git branch)

## How Hooks Work

Configuring a hook rule requires specifying three things: **which event to trigger on**, **which targets to match**, and **which script to run**.

When triggered, the CLI packages the event's details (trigger reason, tool name, command content, etc.) into JSON and passes it to your script via **standard input** (stdin). The script reads this information and decides how to respond.

The script's response is determined by two things:

- **Exit code**: `0` means allow, `2` means block, other non-zero values default to allow
- **Standard output** (stdout): can include explanatory text

Even if the script errors or times out, the CLI **will not interrupt your work** as a result. This "allow on failure" design is called fail-open, preventing hook errors from becoming blockers.

::: warning Note
Precisely because of fail-open, Hooks are suitable for alerts and lightweight interception, but **should not be used as the sole security barrier**. For truly high-risk operations, rely on permission approvals and manual confirmation.
:::

## Quick Start: A Minimal Hook

The following hook flashes a notification in the terminal title bar each time a background task completes (macOS requires `terminal-notifier` to be installed):

```toml
# Written in ~/.kimi-code/config.toml
[[hooks]]
event = "Notification"           # Trigger: when a background task status changes
matcher = "task\\.completed"     # Only care about "completed" notifications
command = "terminal-notifier -title Kimi -message 'Task done'"
```

Save the config and running sessions pick up the new rule automatically (as long as file watching is enabled); a notification will appear the next time a background task completes.

## Configuration

All hook rules are written in the `[[hooks]]` array in `~/.kimi-code/config.toml`, where each entry is one rule:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `event` | `string` | Yes | Trigger event name; must be one of the events in the [event reference](#event-reference) |
| `matcher` | `string` | No | A regular expression to filter event targets; if omitted, matches all |
| `command` | `string` | Yes | The shell command to run when triggered |
| `timeout` | `integer` | No | Timeout in seconds, range 1–600; defaults to 30 seconds |

`[[hooks]]` only allows these four fields; extra fields will cause the config file to fail to load.

**When multiple rules match the same event**, all matching hooks run in parallel; multiple rules with identical `command` values run only once.

Hook rules live only in your user-level `config.toml` and in local plugins — there is no project-level hook file, so content checked out on a remote target can never inject hook definitions into your session.

When file watching is enabled (the default), changes to `[[hooks]]` in `config.toml` apply automatically to running sessions as soon as you save, without running `/reload` or `/plugins reload`. If you disable file watching with `[watch] enabled = false` or `KIMI_CODE_WATCH=false`, run `/reload` to reload external edits to `config.toml`.

Hook commands always execute on the machine running Kimi Code, with the current session's **local** project directory as their working directory. When the session is bound to a [remote environment](../guides/remote-environment.md), hooks that reference project paths operate on that local directory (the carrier of the binding), never on the target; running hooks on the target itself is not supported and remains a future, undesigned concept.

<details>
<summary>Process group and timeout handling</summary>

On non-Windows platforms, hook processes run in a separate process group; on timeout, the CLI first sends a signal to give the script a chance to clean up, then forcibly terminates it.

</details>

### Event Data Format

Each time a hook triggers, the CLI passes the following base information to the script via stdin:

```json
{
  "hook_event_name": "PreToolUse",
  "session_id": "session_abc",
  "session_title": "Fix the login page",
  "client_type": "kimi_code_cli",
  "cwd": "/path/to/project"
}
```

Specific events will also include additional fields (such as tool name and command content); see the [event reference](#event-reference). All field names use snake_case.

Events triggered by an agent (such as `PreToolUse`, `PostToolUse`, `TurnStarted`, and `Stop`) also include `agent_id`: `"main"` for the main agent, or the subagent's own ID when triggered inside a subagent. Each agent counts `turn_id` and `step` independently, so use `agent_id` to tell concurrent agents apart within the same `session_id`. Session-level events (`SessionStart`, `SessionEnd`, `SessionHeartbeat`, `SubagentStart`, `SubagentStop`) do not include `agent_id`.

## Return Values

After the script exits, the CLI determines the hook's intent based on the exit code:

| Exit code | Meaning | CLI behavior |
| --- | --- | --- |
| `0` | Normal exit, allow | Continue execution; stdout content (if any) may be appended to context |
| `2` | Intentional block | Stop the current operation; stderr content (printed via `console.error`) is used as the reason for blocking |
| Other non-zero | Script error | Default allow (fail-open) |
| Timeout or crash | Script exception | Default allow (fail-open) |

When a hook fails to execute — it cannot be started, times out, or exits with an error code — the CLI logs the failure and shows a one-time warning in the session; later failures are only logged. Blocking decisions stay fail-open: a failed hook never blocks an operation.

You can also return a JSON object via stdout to block:

```json
{
  "hookSpecificOutput": {
    "permissionDecision": "deny",
    "permissionDecisionReason": "Please use rg instead of grep"
  }
}
```

### Structured output fields

When the script exits with code `0`, it can print a JSON object on stdout and use `hookSpecificOutput` to carry structured instructions:

| Field | Applies to | Effect |
| --- | --- | --- |
| `permissionDecision` / `permissionDecisionReason` | Blockable events | `"deny"` blocks, equivalent to exit code `2` |
| `additionalContext` | `SessionStart`, `UserPromptSubmit`, `PostToolBatch` | Injects a piece of text into the model context; visible to the model but never shown as a message in the UI |
| `updatedInput` | `PreToolUse` | Replaces the tool call's input object entirely (not merged); schema validation, path/plan guards, and permission approval all see the replaced input |
| `updatedToolOutput` | `PostToolUse` | Replaces the tool result, as a string or an array of content parts; both the model and the UI see the replaced content |
| `appendToolOutput` | `PostToolUse` | Appends text in order after a newline at the end of the full original tool output (or `updatedToolOutput`) without dropping content beyond the 2,000-character `tool_output` preview; subject to the engine's overall 50,000-character tool output cap |

When multiple hooks match the same event, results merge in configuration order: blocking wins; `updatedInput` / `updatedToolOutput` take the last valid rewrite; `appendToolOutput` and `additionalContext` values are concatenated in order. Malformed rewrites (such as a non-object `updatedInput`) are never silently ignored: `PreToolUse` blocks the call with an explanation, and `PostToolUse` keeps the original result and shows a one-time hook warning.

::: info Which events support blocking?
Only **blockable events** (`PreToolUse`, `Stop`, `UserPromptSubmit`) can block the main flow. `PostToolUse` cannot block, but it can rewrite the tool result via `updatedToolOutput` or `appendToolOutput`, so the CLI waits for it to finish; `PostToolBatch` runs after all tool calls in a step settle, and the CLI waits up to a bounded 5-second budget to collect `additionalContext` for the next step. All other events are **observation-only events**: they fire and forget, and the main flow is unaffected regardless of what the script returns.
:::

## Event Reference

| Event | Matcher matches | Supports blocking? | Description |
| --- | --- | --- | --- |
| `UserPromptSubmit` | The text submitted by the user | ✓ | Triggered once when the user sends a message, before it is accepted or queued (`is_steer` is `true` for a message steered into a running turn; a queued message that is later promoted to a steer does not trigger it again); the message is neither queued nor sent to the model until the script returns, and submissions are checked in order; returned text is attached to the message context; a blocked message is not queued, recorded, or sent to the model, and a turn that is already running continues |
| `UserPromptQueued` | The queued prompt text | — | Triggered when a message is queued while a turn is still running; payload includes `prompt_id`, `prompt`, `queue_length` |
| `PreToolUse` | Tool name | ✓ | Triggered before a tool call (before permission checks); the tool will not execute if blocked; `updatedInput` can replace the tool input |
| `Stop` | Empty string | ✓ | Triggered after a turn completes; payload includes `turn_id`, `step`, `first_step_of_turn`, `finish_reason`, `usage` (token usage for the final step), `response_text` (the turn's final answer text, `null` when there is none), `transcript_path` (the session transcript file path), and `stop_hook_active` (whether this is a Stop continuation turn); if blocked, a message starts a new continuation turn; the continuation turn also triggers Stop (with `stop_hook_active` set to `true`), but its block is ignored to prevent loops |
| `TurnStarted` | Turn origin kind (e.g. `user`, `task`, `system_trigger`) | — | Triggered when a new turn begins; payload includes `turn_id`, `origin_kind`, `origin_name`, `prompt` |
| `PostToolUse` | Tool name | — | Triggered after a tool executes successfully; `tool_output` in the payload previews the first 2,000 characters; `updatedToolOutput` can replace the result or `appendToolOutput` can append to the full output, and the CLI waits for the script to finish |
| `PostToolUseFailure` | Tool name | — | Triggered after a tool fails or is blocked |
| `PostToolBatch` | Comma-joined tool names in the step | — | Triggered after all tool calls in a step finish; payload includes `turn_id`, `step`, `tool_names`, and `tools` (`tool_call_id`, `tool_name`, `is_error`); the CLI waits up to 5 seconds, and returning `additionalContext` injects context before the next step |
| `PermissionRequest` | Tool name | — | Triggered just before waiting for user approval |
| `PermissionResult` | Tool name | — | Triggered after approval completes |
| `SessionStart` | `startup` or `resume` | — | Triggered after a session starts or resumes; payload includes `source`, `model`, `profile`; returning `additionalContext` injects session background into the model (not shown to the user) |
| `SessionEnd` | `exit` or `archive` | — | Triggered after a session closes; `archive` means the session was archived rather than exited; not triggered when `kimi web` unloads an idle session from memory, nor when such an unloaded session is later archived or deleted; the transparent reload does not trigger `SessionStart` |
| `SessionHeartbeat` | Empty string | — | Triggered every 60 seconds while the session is alive; the timer runs only when this event is configured; payload includes `uptime_ms`; pauses while `kimi web` has the session unloaded, and `uptime_ms` restarts after reload |
| `SubagentStart` | Sub-agent name | — | Triggered before a sub-agent starts running |
| `SubagentStop` | Sub-agent name | — | Triggered after a sub-agent completes successfully |
| `TaskStarted` | Task kind (`agent`, `process`, or `question`) | — | Triggered when a background task starts; payload includes `task_id`, `description`, `detached` |
| `StopFailure` | Error type | — | Triggered after the current turn fails due to an error |
| `Interrupt` | Empty string | — | Triggered when the user interrupts the turn (e.g. pressing Esc); not fired for timeouts or programmatic aborts; fires in place of `Stop`; payload includes `reason` |
| `PreCompact` | `manual` or `auto` | — | Triggered before context compaction begins; return values are completely ignored |
| `PostCompact` | `manual` or `auto` | — | Triggered after context compaction completes |
| `Notification` | Notification type (e.g. `task.completed`) | — | Triggered once when a background task ends and the agent is notified, for example when it completes, fails, times out, or is stopped; payload includes `notification_type`, `title`, `body`, `severity`, `source_kind`, `source_id` |

## Example: Blocking Dangerous Shell Commands

The following hook checks the command content before the Agent calls the `Bash` tool and blocks it if `rm -rf` is detected:

```toml
[[hooks]]
event = "PreToolUse"
matcher = "Bash"
command = "node ~/.kimi-code/hooks/block-dangerous-bash.mjs"
timeout = 5
```

```js
// block-dangerous-bash.mjs
// Read event data passed by the CLI from stdin
let input = '';
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  const payload = JSON.parse(input);         // Parse event data
  const command = payload.tool_input?.command ?? '';

  if (command.includes('rm -rf')) {
    // Explain the blocking reason via stderr; exit code 2 means block
    console.error('Dangerous command detected, blocked');
    process.exit(2);
  }
  // Normal exit (exit code 0) means allow
});
```

After blocking, Kimi Code CLI writes the blocking reason back into the context, and the model can use this to choose a safer alternative.

::: warning Note
This example only demonstrates the blocking mechanism and is not a production-grade security parser. Real scenarios are better served by whitelists, or a dedicated shell parser to handle quoting, variable expansion, and multi-command sequences.
:::

## Next steps

- [Configuration](#configuration) — Full field reference for `[[hooks]]` in `config.toml`
- [Agents and sub-agents](./agents.md) — Use the `SubagentStop` event to trigger notifications after a sub-agent completes
