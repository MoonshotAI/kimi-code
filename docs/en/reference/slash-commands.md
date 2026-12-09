# Slash Commands

Slash commands are built-in control commands provided by Kimi Code CLI in the interactive TUI, covering account configuration, session management, mode switching, information queries, and more. Type `/` in the input box to trigger command completion — the candidate list filters in real time as you continue typing; command aliases are also matched.

After typing the full command name, press `Enter` to execute. If the `/`-prefixed input does not match any built-in or Skill command, it is sent to the Agent as a regular message.

::: tip
Some commands are only available in the idle state. Executing these commands while a session is streaming output or compacting context will be blocked — press `Esc` or `Ctrl-C` to interrupt first. The "Always available" column in the tables below indicates commands that are also available during streaming.
:::

## Account & Configuration

| Command | Alias | Description | Always available |
| --- | --- | --- | --- |
| `/login` | — | Select an account or platform and log in: Kimi Code uses OAuth device-code flow; Kimi Platform uses API key login | No |
| `/logout` | `/disconnect` | Clear credentials for the currently selected account | No |
| `/provider` | `/providers` | Open the interactive provider manager to view, add, and remove configured providers. See [Platforms & Models — `/provider` and provider management](../configuration/providers.md#provider-—-interactive-provider-management) | Yes |
| `/provider refresh [providerId]` | — | Re-fetch model lists from providers at runtime: without an argument, refresh every provider; with one, refresh only that provider. Added and removed models are reported per provider | Yes |
| `/model` | — | Switch the LLM model used in the current session; while the agent is busy the switch applies from the next turn | Yes |
| `/secondary-model` | `/subagent-model` | Pick the default model for subagents (writes `[secondary_model] default_model`; see the [subagent model pool](../configuration/config-files.md#subagent-model-pool)) | Yes |
| `/advisor [<on \| off \| status \| model>]` | — | Configure or toggle Advisor Mode (`[advisor]`; see [advisor](../configuration/config-files.md#advisor)). Desktop and Web accept the same command: bare `/advisor` or a model alias opens Settings → Agent, while `on` / `off` / `status` read or write the config | Yes |
| `/settings` | `/config` | Open the settings panel inside the TUI | Yes |
| `/experiments` | `/experimental` | Open the experimental feature panel | No |
| `/permission` | — | Select a permission mode | Yes |
| `/editor` | — | Configure the external editor launched by `Ctrl-G` | Yes |
| `/theme` | — | Switch the terminal UI color theme | Yes |

## Session Management

| Command | Alias | Description | Always available |
| --- | --- | --- | --- |
| `/new` | `/clear` | Start a fresh session in the current environment, discarding the conversation | No |
| `/sessions` | `/resume` | Browse historical sessions and switch to / restore one | No |
| `/worktree` | — | List, create, switch into, and delete Git worktrees for the current repository. See [Worktrees](../guides/worktrees.md) | No |
| `/tasks` | `/task` | Browse the background task list | Yes |
| `/cron` | — | List scheduled cron tasks; in the panel, `n` creates a task, `x` deletes one, and `r` refreshes the list | Yes |
| `/fork` | — | Fork a new session from the current one, preserving the full conversation history; you stay in the current session | No |
| `/title [<text>]` | `/rename` | Without arguments, display the current session title; with an argument, set a new title (max 200 characters) | Yes |
| `/compact [<instruction>]` | — | Compact the current conversation context to free up token usage; an optional custom instruction can hint to the model what to preserve; when used while the agent is busy, the command joins the message queue and runs in order; it is skipped if the context was auto-compacted while it waited | Yes |
| `/undo [<count>]` | — | Undo recent prompts from the active context. Without a count, opens a selector; with a count, undoes that many prompts. Prompts before the last compaction cannot be undone. Undoing also rolls back the todo list and plan mode state produced by those prompts. Code changes are reverted only when [Operation Log](#operation-log-experimental) is enabled | No |
| `/find [<query>]` | — | Search the conversation in fullscreen mode; opens the transcript search, optionally seeded with a query | Yes |
| `/operation [list]` | `/op` | List recorded repository operations newest first, including their full operation ids; requires [Operation Log](#operation-log-experimental) | No |
| `/operation undo` or `/operation redo` | `/op` | Undo or redo one repository operation without changing the conversation; requires [Operation Log](#operation-log-experimental) | No |
| `/operation restore <operation-id>` | `/op` | Restore the repository view recorded by an arbitrary operation; requires [Operation Log](#operation-log-experimental) | No |
| `/reload` | — | Reload the current session and apply the latest `config.toml` settings (providers, models, etc.) and `tui.toml` UI preferences, without restarting the CLI; the agent is also notified of external changes to AGENTS.md files, skills, and subagent profiles or models | No |
| `/reload-tui` | — | Reload only the `tui.toml` UI preferences (theme, editor, notifications, etc.) without rebuilding the session | Yes |
| `/init` | — | Analyze the current codebase and generate `AGENTS.md` | No |
| `/export-md [<path>]` | `/export` | Export the current session as a Markdown file | No |
| `/export-debug-zip` | — | Export the current session as a debug ZIP archive (same behavior as [`kimi export`](./kimi-command.md#kimi-export)) | No |
| `/copy` | — | Copy the last assistant message to the clipboard | No |
| `/clipboard` | — | Diagnose clipboard paste: platform, native module, clipboard formats, and a real read | No |
| `/add-dir [<path>]` | — | Add an extra workspace directory to the current session. Run without a path (or with `list`) to list configured directories. When adding, choose whether to remember the directory for the project in the workspace registry | No |
| `/web` | — | Open the current session in the web UI: the TUI exits and the same process starts a new foreground server on the next free port, then opens the session in your browser. See [`kimi web`](./kimi-command.md#kimi-web) | Yes |
| `/desktop` | `/install-desktop` | Open the current session in the Kimi Code desktop app through its `kimi-code://sessions/<id>` link, then exit the TUI; when the app cannot be opened, the install page address is printed. Run `/desktop install` (or its `/install-desktop` alias) to open the desktop download page instead (URL follows the active region: `https://www.kimi.com/code` or `https://www.kimi.ai/code`). See [`kimi install-desktop`](./kimi-command.md#kimi-install-desktop) | Yes |
| `/remote-control` | `/rc` | Open the current session through Kimi Remote Control. See [Remote Control](../guides/remote-control.md) | Yes |
| `/import-sessions` | — | Import recent Claude Code and Codex sessions | No |

### Operation Log (experimental)

Operation Log records each foreground tool call that changes a local Git repository as one operation, including its before and after repository views. A tool call that leaves the repository unchanged creates no operation. The recorded view covers the file tree plus Git `HEAD` and refs; conversation history is not part of an operation.

Enable it through `/experiments`, or set `[experimental] operation_log = true` in `config.toml`. `/operation list` shows full operation ids for use with `restore`; `undo` and `redo` move through consecutive operations, while `restore` selects any recorded view. `/undo` keeps its turn-based conversation semantics and delegates repository restoration to Operation Log for the removed turns.

Restoration is rejected when the current or target view contains staged changes, a merge or rebase is in progress, or the repository contains writes that Operation Log cannot attribute. Capture failures stop the tool call instead of silently skipping the record. Background or detached-process writes are not tracked as recoverable operations, and Tower missions are not rolled back as one unit.

Operation data lives in `.git/kimi-operation-log` inside the repository. By default, the log accepts at most 1000 operations, entries from the last 30 days, and 1 GiB total data, whichever limit is reached first; appending beyond a limit fails instead of silently deleting history. See [Operation Log configuration](../configuration/config-files.md#operationlog) and [repository operation data](../configuration/data-locations.md#repository-operation-data).

## Modes & Run Control

| Command | Alias | Description | Always available |
| --- | --- | --- | --- |
| `/yolo` | `/yes` | Open the permission mode list with Ask When Needed preselected; press `Enter` to confirm. In this mode, routine edits and commands run automatically; risky actions, questions, and plans still ask | Yes |
| `/auto` | — | Open the permission mode list with Never Ask preselected; press `Enter` to confirm. In this mode, everything runs and is decided automatically; only plans in Plan mode wait for your review | Yes |
| `/plan [on\|off]` | — | Toggle Plan mode. Without arguments, flips the current state; explicitly passing `on`/`off` forces the setting. Simply toggling does not create an empty plan file | Yes |
| `/plan clear` | — | Clear the current plan | No |
| `/spec [on\|off\|resume]` | — | Toggle Spec mode. Without arguments, flips the current state; `on`/`off` force the setting; `off` also discards a blocked spec-goal; `resume` continues a blocked spec-goal after the blocker is cleared. Unlike Plan mode, a spec is written into your repository as a long-lived artifact — see [Built-in Tools](./tools.md#spec-mode) | No |
| `/effort` | `/thinking` | Switch the thinking effort | Yes |
| `/workflow <name> [<args>...]` | — | Run or manage workflows (list, status, cancel, or run by name) | Yes |
| `/swarm on\|off` | — | Turn swarm mode on or off without sending a prompt. `AgentSwarm` only runs while swarm mode is on. | No |
| `/swarm <task>` | — | Turn swarm mode on, then send `<task>` as a normal prompt. If the turn completes normally, swarm mode turns off automatically. In `manual` permission mode, Kimi Code asks whether to switch to Ask When Needed or Never Ask mode before starting. | No |
| `/hello-world` | — | Flip hello-world mode. The mode is a staged development run workflow with phase gates (requirements→design→implement→test→review→docs→deliver); its artifacts land in the four files under `specs/<id>/` | No |
| `/hello-world on\|off` | — | Turn hello-world mode on or off without sending a prompt | No |
| `/hello-world <task>` | — | Turn hello-world mode on and record `<task>`, then send `<task>` as a normal prompt. The run survives across turns and only ends at `/hello-world off`. In `manual` permission mode, Kimi Code asks whether to switch to Ask When Needed or Never Ask mode before starting | No |
| `/hello-world status` | — | Show the run panel: stage, task, checklist items with evidence, and waivers | No |
| `/hello-world next` | — | Manually advance to the next stage; does nothing on the last stage | No |
| `/hello-world phase <stage>` | — | Jump to the given stage; stages only move forward | No |
| `/hello-world skip <item>` | — | Waive one checklist item and record it (the item is marked `waived`) | No |
| `/tower` or `/tower status` | — | Show the base, missions, roster, review gates, inbox, concurrency, and recent activity without starting a model turn | Yes |
| `/tower on` | — | Turn Tower mode on without changing the recorded base or sending a prompt; first initialization defaults to the current local branch | Yes |
| `/tower off` | — | Exit Tower mode without stopping running background agents or removing `.tower/` state | Yes |
| `/tower <base-branch>` | — | Enable Tower and set or re-anchor the local base branch that missions merge into; this does not send an objective | Yes |
| `/tower teardown` | — | Ask the agent to remove eligible mission worktrees while protecting dirty or live-agent worktrees; branches and `.tower/comms/` are kept, and Tower mode stays on | Yes |
| `/goal [...]` | — | Start or manage an autonomous goal | See below |

Plan, Spec, Swarm, hello-world, and Tower are mutually exclusive: enabling one of them leaves whichever conflicting mode was active. Plan and Swarm may run together, and so may Plan and hello-world. `Shift-Tab` cycles between Plan and Spec: with neither active it enters Plan, the next press switches to Spec, and the next press turns Spec off, repeating. It never enters or leaves Swarm, hello-world, or Tower — use `/swarm`, `/hello-world`, and `/tower` for those modes.

For the stage gates, run artifacts, and evidence-based advancement rules of hello-world mode, see [hello-world dev workflow mode](../guides/hello-world.md).

Tower is experimental. For enablement, workflow, safety, and cleanup boundaries, see [Tower multi-agent collaboration](../guides/tower.md).

::: warning
`/yolo` skips approval for regular tool calls. Please make sure you understand the potential risks before enabling it. Plan mode exit approval is not bypassed by `/yolo`; `Bash` inside Plan mode is still subject to the regular `/yolo` allow rules.
:::

## Autonomous Goal

`/goal` starts or manages goal mode: a persistent objective that Kimi Code works toward across automatically continuing turns. For usage guidance and examples, see [Interaction and input: Goal mode](../guides/interaction.md#goal-mode).

```sh
/goal Update the checkout docs, run docs build, and stop if still blocked after 20 turns
```

| Command | Action | Availability |
| --- | --- | --- |
| `/goal` or `/goal status` | Display the current goal along with its status, elapsed time, turn count, and token count | Always available |
| `/goal pause` | Pause an active goal and keep it | Always available |
| `/goal resume` | Resume a paused or blocked goal | Idle only |
| `/goal cancel` | Remove the current goal | Always available |
| `/goal replace <objective>` | Replace the saved goal with a new objective | Idle only |
| `/goal next <objective>` | Queue an upcoming goal for this session. If no goal is active, start it immediately. The agent does not see queued goals until the current goal completes | Always available |
| `/goal next manage` | Open the upcoming-goal manager. Use <kbd>↑</kbd> / <kbd>↓</kbd> to browse, <kbd>Space</kbd> to select a goal for moving, selected <kbd>↑</kbd> / <kbd>↓</kbd> to reorder it, <kbd>E</kbd> to edit, <kbd>D</kbd> to delete, and <kbd>Esc</kbd> to cancel. In the edit field, use <kbd>Shift-Enter</kbd> or <kbd>Ctrl-J</kbd> for a new line and <kbd>Enter</kbd> to save | Always available |

The words `status`, `pause`, `resume`, `cancel`, `replace`, and `next` act as subcommands only when they are the first word after `/goal`. If your objective needs to start with one of those words, put `--` before it:

```sh
/goal -- cancel the old rollout note after the new docs are published
```

If an upcoming goal needs to start with `manage`, put `--` after `next`:

```sh
/goal next -- manage the release checklist
```

In non-interactive prompt mode, only the create forms start goal mode:

```sh
kimi -p "/goal Fix the failing checkout test"
```

Prompt mode exits with code `0` when the goal completes, `3` when it blocks, and `6` when it pauses. Other `/goal` subcommands, including `next`, are TUI controls and are not handled by `kimi -p`.

## SuperAgent (experimental)

`/superagent` reports on and controls the experimental [SuperAgent mode](../guides/superagent.md). It prefers the in-process runtime of the current window and only falls back to the REST API of `kimi web`; when neither is available it prints how to enable it.

| Command | Action | Always available |
| --- | --- | --- |
| `/superagent` or `/superagent status` | Show workspace, run state, accept mode, ticket counts, and health | Yes |
| `/superagent tickets` | List open tickets with stage and id |
| `/superagent spaces` | List spaces with their open-ticket count and goal | Yes |
| `/superagent ticket <ticket-id>` | Show one ticket's mandate, worker session, latest report, pull request, and end state | Yes |
| `/superagent sources` | List event sources with failures and the last error | Yes |
| `/superagent poll <source-id>` | Poll one source now | Yes |
| `/superagent policy` | Show policy version, accept mode, enabled rules, and sources | Yes |
| `/superagent policy reset` | Rebuild the policy from the config file and hand ownership back to config | Yes |
| `/superagent stop <ticket-id>` | Stop one ticket and withdraw its mandate | Yes |
| `/superagent pause` or `/superagent resume` | Pause or resume dispatch and new evaluations | Yes |
| `/superagent panel` | Open the full-screen panel: Overview, Tickets, Spaces, Sources, Policy, Health | Yes |
| `/superagent start` | Report whether the runtime is reachable, or how to enable and start it | Yes |
| `/superagent mode on\|off\|status` | Enter, leave or query coordination mode: the main agent only coordinates and workers run the tickets | Yes |

## Information & Status

| Command | Alias | Description | Always available |
| --- | --- | --- | --- |
| `/help` | `/h`, `/?` | Show keyboard shortcuts and all available commands | Yes |
| `/btw [question]` | — | Open a side conversation in a forked sub-Agent without affecting the current main Agent turn; without a question, opens the panel first to wait for input | Yes |
| `/usage` | — | Show token usage, context consumption, and quota information | Yes |
| `/status` | — | Show the current session runtime state: version, model, working directory, permission mode, etc. | Yes |
| `/mcp` | — | List MCP servers and their connection status in the current session | Yes |
| `/plugins` | — | Open the interactive plugin manager | Yes |
| `/version` | — | Display the Kimi Code CLI version number | Yes |
| `/workspace` | — | Switch between your personal workspace and business workspaces on a Kimi Code account | No |
| `/feedback` | `/bug` | Submit feedback with session diagnostic logs and optional codebase context | Yes |

## Exit

| Command | Alias | Description | Always available |
| --- | --- | --- | --- |
| `/exit` | `/quit`, `/q` | Exit Kimi Code CLI | No |

## Built-in skill commands

Kimi Code CLI ships with a set of built-in Skills that appear directly as `/<name>` slash commands. Unlike external Skills, they do not require the `skill:` prefix and are available out of the box.

| Command | Description |
| --- | --- |
| `/mcp-config` | Configure MCP servers and handle MCP OAuth login. See [MCP](../customization/mcp.md) |
| `/custom-theme [<text>]` | Create or edit a custom TUI color theme. See [Themes](../customization/themes.md) |
| `/update-config` | Inspect or edit `config.toml` (model, provider, permission, hooks) and `tui.toml` (theme, editor, notifications, auto-update) |
| `/check-kimi-code-docs` | Answer Kimi Code product questions (CLI usage, configuration, membership, error codes) against the official docs |
| `/import-from-cc-codex` | Import Claude Code and Codex instructions, skills, and MCP settings into Kimi Code |
| `/sub-skill` | Discover and reorganize the local skill inventory into hierarchical sub-skill bundles. Includes `/sub-skill.review` (read-only proposal) and `/sub-skill.consolidate` (apply the reorganization) |
| `/write-goal` | Turn a rough intention into a well-specified `/goal` objective — a completion contract with a finish line, proof, boundaries, and a stop rule. See [Goal mode](../guides/interaction.md#goal-mode) |

All built-in Skill commands are only available in the idle state.

## Skill Dynamic Commands

Activated external Skills are automatically registered as slash commands. Ordinary external Skills use the `skill:` namespace prefix:

```
/skill:<name> [extra text]
```

For example, `/skill:code-style` loads the Skill named `code-style` and sends it to the Agent; any text appended after the command is concatenated to the Skill prompt.

External sub-skills appear directly in the slash command panel with dotted names:

```
/<parent-skill>.<sub-skill> [extra text]
```

For example, a child Skill named `review` inside a parent Skill named `code-style` is shown as `/code-style.review`. The dotted command name is derived from the hierarchy; the child `SKILL.md` can keep its local `name`.

For convenience, external Skill commands also support a shorthand form that omits the `skill:` prefix — `/<name>` — as long as the name is not taken by a system slash command or a plugin command. That is, `/code-style` falls back to matching `/skill:code-style`.

Built-in Skills shipped with Kimi Code CLI appear directly as `/<name>` in the slash command panel. For example, `/mcp-config` helps configure MCP servers and handle MCP OAuth login, and `/custom-theme [extra text]` invokes the custom-theme workflow to create or edit a TUI theme.

::: info
External Skill commands entered while the agent is busy are queued behind the running turn instead of being rejected — press `Ctrl-S` to steer a queued command into the running turn immediately. `flow`-type Skills are also exposed via `/skill:<name>` — there is no separate `/flow:` namespace.
:::

For installing and authoring Skills, see [Agent Skills](../customization/skills.md).

## Next steps

- [Keyboard Shortcuts](./keyboard.md) — Quick reference for TUI keyboard operations
- [Built-in Tools](./tools.md) — Complete reference for tools the Agent can call
