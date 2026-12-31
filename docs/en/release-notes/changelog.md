---
outline: 2
---

# Changelog

This page documents the changes in each Kimi Code CLI release.

## 2.12.0 (2026-12-30)

### Features

- Add a Chinese interface to the terminal UI, selectable under `Language` in `/settings`
- Enable prompt prediction by default in the terminal UI

### Polish

- Show an input box while the fullscreen terminal UI is loading and keep what is typed into it
- Read images and videos with `Read` in new sessions; update permission rules and hook matchers targeting `ReadMediaFile` to target `Read`
- Switch session lock takeover to cooperative handoff requests, with confirmation before ending another instance's background tasks
- Stop reloading `tui.toml` and plugins with `/reload`; use `/reload-tui` and `/plugins reload` instead
- Stop processes started with `&` or `nohup` when a session closes or Kimi Code exits on macOS and Linux

### Bug Fixes

- Fix `/compact` finishing before compaction completes or ignoring cancellation in editors using `kimi acp`
- Fix stuck tool cards, missing context usage, or outdated messages after reopening sessions in editors using `kimi acp`
- Fix errors reporting only "Internal error" and missing permission configuration or MCP connection warnings in editors using `kimi acp`
- Fix `/undo` in the terminal removing more conversation than the selected prompt
- Fix multiple Windows compatibility issues across updates, shell command execution and stopping, paths, and concurrent sign-in
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries

## 2.11.1 (2026-12-27)

### Polish

- Optimize prompts

## 2.11.0 (2026-12-23)

### Polish

- Polish subagent model configuration rules and interactions via the `/secondary-model` command
- Add `--stdin` and `--file` flags to `kimi -p` to read prompts from stdin or a UTF-8 file
- Support installing plugins from Git repository URLs or GitHub and GitLab monorepo subdirectories with `/plugins install`
- Support receiving and inserting follow-up messages during a turn in `kimi acp`
- Remove the default 10-minute timeout for background Bash tasks
- Switch terminal theme automatically with terminal light/dark mode when `theme = auto` is set
- Support running `/goal resume` during a turn or foreground `!` command to continue the goal once it finishes
- Support `[model_overrides] stream = false` in `config.toml` for non-streaming model requests
- Reduce memory usage from heavy streaming tool output in long sessions
- Experimental: add Tool approval review, where a separate model reviews Bash and MCP tool calls in Ask When Needed and Never Ask modes
- Experimental: enable New fullscreen renderer (Beta) in `/lab` for modal model and status panels and improved mouse interaction and image previews

### Bug Fixes

- Fix incomplete MCP tool pagination and duplicate tool calls after dropped responses or malformed results
- Fix losing the latest instruction when reopening or forking a session compacted after an interrupted tool call
- Fix empty error messages on non-JSON gateway error pages and auto-compact oversized images before retrying
- Fix occasional crashes when exiting CLI right after a reply and pixel misalignment when pasting images with `Alt+V` on Windows
- Make various refinements and fix known issues. See the full changelog on [GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md)
## 2.10.2 (2026-12-21)

### Bug Fixes

- Fix truncated replies and repeated empty-response retries near the model context window limit.
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 2.10.1 (2026-12-15)

### Polish

- Compact the context automatically after the current turn when `/compact` is sent during a reply.
- Apply new or updated MCP server configurations automatically.
- Support case-insensitive matching in `@` file completion, with exact matches shown first.
- Preserve original image resolution when reading and pasting images.
- Preserve the entire first user message during context compaction.
- Support disabling specific skills in `config.toml`.

### Bug Fixes

- Fix context compaction failing repeatedly or triggering unexpectedly.
- Fix background commands being interrupted by oversized output and background processes crashing unexpectedly after exit.
- Fix certain MCP tools causing persistent session errors.
- Fix styling on overly wide lines overflowing onto the next line in fullscreen mode.
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 2.10.0 (2026-12-10)

### Polish

- Experimental: batch-schedule Tower subagents via scripts to reduce token usage.
- Improve execution ordering for parallel tool calls.
- Apply changes to `hooks` in `config.toml` automatically without manual reloading.
- Make agent responses more direct, with fewer unnecessary disclaimers and redundant explanations.
- Remove global full-text search (`/api/v1/search` and its configuration options are no longer available).

### Bug Fixes

- Fix MCP servers and background command processes remaining running after exiting the CLI.
- Fix tasks still running when stopped immediately after approving a command or sending a message.
- Fix valid `config.toml` configurations causing errors during sign-in, sign-out, or workspace switching, and other service configurations being removed on sign-out.
- Fix occasional failures when compacting long conversations and when resuming older sessions with images, videos, or audio.
- Fix multiple Windows compatibility issues across sign-in, path completion, `worktree` cleanup, and status line commands.
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 2.9.1 (2026-12-07)

### Bug Fixes

- Show invalid tool call arguments as a failed tool result so the agent can correct the call instead of ending the turn with a provider error. Invalid calls are no longer retried transparently in the background: the failed tool call, the assistant text before it, and its token usage are now kept visible in the conversation.
- Preserve custom extension fields returned by OpenAI-compatible third-party providers, fixing HTTP 400 errors on follow-up requests after tool calls.
- Fix model requests failing with HTTP 400 when an MCP server or user-registered tool provides an empty or untyped parameter schema.

## 2.9.0 (2026-12-03)

### Features

- Add Git worktree support: run `kimi -w` to start a session in an isolated worktree, or use `/worktree` to list, create, switch, and delete worktrees.
- Add the `/workspace` slash command to switch between personal and business workspaces.
- The terminal UI now starts in fullscreen mode by default; switch back to Regular in `/settings` → `TUI mode`.
- Search conversations in fullscreen mode with `Ctrl+F` or `/find`.
- Mouse-wheel scrolling in fullscreen mode now defaults to `auto` speed; adjust Scroll speed in `/settings`.
- MCP tools now load on demand by default.
- Rename the Lab command to `/lab` and refine its options and interactions.

### Bug Fixes

- Fix known issues with external Hooks.
- Fix automatic compaction being discarded and turns ending as cancelled when `loop_control.compaction_trigger_ratio` is set below `0.85`.
- Fix undone or follow-up prompts being duplicated, misassigned, or reappearing, and `/undo` failing right after a turn, when reopening or forking older sessions.
- Fix known issues with ACP editors.
- Make various refinements and fix known issues.

## 2.8.1 (2026-11-26)

### Bug Fixes

- Fix some issues with the Gemini provider.
- Fix `unloaded_tool` session errors when tools change or a session resumes.

## 2.8.0 (2026-11-25)

### Polish

- Improve prompt prediction; enable it in `/experiments`.
- In the TUI, consecutive queued turns skip intermediate completion alerts; background tasks still notify.

### Bug Fixes

- Fix sessions that could not be restored after their model became unavailable.
- Fix several known issues and make refinements. See [GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for technical entries.

## 2.7.3 (2026-11-24)

### Bug Fixes

- Fix sessions that could not open after their model became unavailable.

## 2.7.2 (2026-11-20)

### Bug Fixes

- Web: Fix the draft thinking effort inherited from the global thinking setting reverting to the model default after sending.

## 2.7.1 (2026-11-20)

### Bug Fixes

- Fix turn-specific fork failures after restoring sessions with in-turn steering.
- Keep queued prompts pending until background notification turns finish.
- Web: Fix draft thinking effort selections reverting to the model default after sending.
- Web: Fix the input composer disappearing when accessed over insecure HTTP.

## 2.7.0 (2026-11-19)

### Features

- Add a Follow-up behavior setting under `/settings`; choose Steer to make Enter steer your message into the running turn instead of queueing it.
- View running foreground agents and their activity in `/tasks`.
- Web: Show project and session titles in browser tab titles.
- Support configuring SSH hosts for Kimi Code projects, with each host using its own Kimi login and optional copied custom model providers.
- Allow resuming sessions that are open in another client.
- Support Amazon Bedrock models. See the [Amazon Bedrock configuration guide](https://moonshotai.github.io/kimi-code/en/configuration/providers.html#bedrock).
- Add experimental next-prompt predictions in the TUI after completed turns. Enable with `KIMI_CODE_EXPERIMENTAL_PROMPT_PREDICTION=1` and press Tab or Right Arrow to accept.

### Bug Fixes

- Fix subagents timing out immediately in `kimi -p` and when `[subagent] timeout_ms = 0` is set.
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 2.6.3 (2026-11-17)

### Bug Fixes

- Fix duplicate output and a lingering loading spinner after foreground shell commands.
- Fix background notifications incorrectly stopping Tower tasks.
- Fix external Stop hooks not running after each completed turn.
- Prevent restored background task notifications from starting model requests when sessions are resumed or forked.
- Fix Windows WebBridge updates failing while the daemon is running.
- Fix several known issues.

## 2.6.2 (2026-11-14)

### Features

- Support optional `search_url` and `feedback_url` fields on custom registry (`api.json`) providers for `WebSearch` and `/feedback`.

### Polish

- Remove the text-only "No attachment" option from `/feedback` (text-only `/feedback` submissions are no longer available), show the current session's files before confirmation, and include session `request_id` metadata.

### Bug Fixes

- Fix multi-second loading delays when reopening long sessions with many tool calls.
- Reject failed or unfinished Kimi media uploads instead of caching unusable file references.
- Fix missing live subagent updates in the Swarm panel during execution.
- web: Improved interactions and fixed known bugs.

## 2.6.1 (2026-11-13)

### Bug Fixes

- Fix multi-second loading delays when reopening long sessions.
- Fix long sessions stalling with empty replies instead of compacting when tool results include notes, errors, or timing headers.

## 2.6.0 (2026-11-12)

We recommend switching to fullscreen mode via `/settings -> TUI mode -> Fullscreen` (takes effect after restarting) for a better experience.

### Features

- Fold consecutive tool calls and thinking into summary lines in fullscreen mode and hide Activated skill cards for model-loaded skills; adjust folding in `/settings`, or set `tool_call_density = "ungrouped"` and `thinking = "ungrouped"` under `[transcript]` in `tui.toml` to keep the previous layout.
- Include hidden and `.gitignore`-ignored paths by default in `@` file path completion, ranking non-ignored files first at equal match quality.
- Keep same-name workspace skills selectable in a dedicated TUI Skills group, with directory, global, or built-in labels distinguishing their sources.
- Support copying selected text with `Ctrl-C` or `Cmd-C` in fullscreen mode, and add a Copy on select toggle in `/settings`.
- Persist user and local-project permission rules (in `config.toml` and trusted `.kimi-code/local.toml`) and apply them when sessions start, with `deny` taking precedence over `ask` and `allow`.
- Add artifact missions in Tower with key-deliverable review and human acceptance, and show mission kinds in status and mission views.

### Polish

- Copy only to the system clipboard outside SSH and mosh instead of also sending OSC 52 through the terminal; set `KIMI_CODE_CLIPBOARD_OSC52=1` to keep the old behavior.
- Allow `primary` as an ordinary `[secondary_model]` model alias; Tower reviewers now use the pool default instead of the primary model, so using the primary model requires selecting an explicit pool alias or setting `default_model`.
- Add the `KIMI_CODE_TUI_ANIMATION_FPS` environment variable (an integer from `1` to `60`) to adjust the frame rate of in-progress title shimmer animations.

### Bug Fixes

- Apply `[[permission.rules]]` from `config.toml` when a session starts, including `deny`, `ask`, and `allow` rules in print mode.
- Follow the current primary directory for default local workdirs after a primary swap while keeping tools, project configuration, and session indexes in sync; pass an explicit `environmentCwd` to retain pinned-directory behavior.
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 2.5.3 (2026-11-10)

### Features

- Improve steer interruption logic.

### Bug Fixes

- web: Improved interactions and fixed known bugs.
- Fix stdio MCP servers configured with script commands such as `npx` failing to start on Windows.

## 2.5.2 (2026-11-06)

### Bug Fixes

- Fix duplicate tool declaration errors in select_tools when MCP tool definitions change.
- web: Fix steered messages being incorrectly queued while a session is running.
- web: Fix project creation when accessing the Web UI over HTTP.

## 2.5.1 (2026-11-05)

### Bug Fixes

- Fix repeated HTTP 400 errors in sessions caused by empty system messages for dynamic tool schemas.
- Fix missing image and video previews in live and reloaded tool results.
- Hide sessions belonging to deleted workspaces from session lists.
- web: Fix session titles not being generated automatically after the first turn of a new session.
- web: Fix local images not displaying when their paths contain spaces.
- web: Fix the session info panel automatically floating over and covering chat messages in narrow layouts.
- web: Hide stale empty implicit workspaces from the workspace list.
- web: Fix tool call summaries repeatedly expanding and collapsing while a response is in progress.

## 2.5.0 (2026-11-04)

### Features

- Use `/model` and `/effort` while the agent is working; changes apply from the next turn.
- Merge project-level Skills from the primary and remembered additional directories; the primary wins name conflicts.
- Create remote sessions in SSH, Docker, or custom-command environments.
- `[workspace] require_trust = false` treats every workspace as trusted and skips trust prompts after `/reload`; use it only when every workspace is trusted.

### Polish

- Web cross-session full-text search is off by default; set `[database] global_search = true` to enable it.
- With only `default_model` configured, newly spawned Agent and AgentSwarm subagents use that model; the legacy `force` key is ignored with a warning.
- Agent and AgentSwarm remove the implicit `primary`; list the main model explicitly in the pool to use it. Without `[secondary_model]`, subagents still inherit the caller's model.

### Bug Fixes

- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 2.4.1 (2026-10-30)

### Polish

- A single file read by the agent now returns at most 100,000 characters or about 25,000 tokens, whichever comes first, instead of up to 500,000 characters; set `max_chars` under `[read]` in config.toml to raise both limits again.
- Optimize built-in prompts.

### Bug Fixes

- web: Improved interactions and fixed known bugs.

## 2.4.0 (2026-10-28)

### Features

- Add `/import-sessions` and `kimi import-sessions` to import Claude Code and Codex sessions from the last 15 or 30 days. Run either one and choose a time range.
- Add `/provider refresh [providerId]` to re-fetch provider model lists at runtime.
- Expand streaming thinking with Ctrl-O.
- Report main-session and subagent status to compatible terminals with OSC 7501, including pending interactions and retained results.
- Support per-task model selection and the `max_running_tasks` limit in Tower, and raise its default agent concurrency limit from 16 to 256.

### Polish

- Plan mode can now only be enabled by the user instead of being entered automatically by the agent; every plan requires user review, Never Ask no longer approves plans automatically, and `kimi -p` skips `default_plan_mode` and cannot approve a plan in a session already in Plan mode.
- Web sessions now unload from memory after 30 minutes idle and resume transparently on next access.
- Improve the layout and interaction experience of some Fullscreen components, including approval option display, mouse selection, and focus switching.
- Move todo lists into expandable transcript cards and remove the old input-area panel and `Ctrl-T` shortcut.
- Improve the built-in `/import-from-cc-codex` skill.

### Bug Fixes

- Reconnect workspace MCP servers automatically with backoff when the initial connection fails or the connection drops; tune the interval with `[mcp] reconnect_initial_delay_ms` and `reconnect_max_delay_ms`.
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 2.3.3 (2026-10-26)

### Polish

- Show a high-usage warning when you turn on swarm mode with `/swarm`.
- Update model switch confirmation prompts.
- Merge the two repeated permission-mode notice lines in the swarm and goal start confirmation prompts into one sentence each.

### Bug Fixes

- Stop showing a failed swarm for `AgentSwarm` calls rejected before any subagent starts, such as while swarm mode is off; after such a rejection, the agent points you to `/swarm` if you asked for a swarm.
- web: Improved interactions and fixed known bugs.

## 2.3.2 (2026-10-25)

### Bug Fixes

- Handle tasks directly by default instead of proactively launching subagents; request delegation explicitly in your message, AGENTS.md, a skill, or an enabled multi-agent mode.
- Agent swarms now start only when you turn on swarm mode: the agent can no longer launch `AgentSwarm` by itself, so swarms are no longer available in `kimi -p` or ACP clients such as Zed.

## 2.3.1 (2026-10-23)

### Features

- Offer to take over a session that is still in use after a retry, so sessions left locked by an exited process can be used again, and add a `KIMI_CODE_SESSION_LOCK=0` switch that turns off the session lock.

### Polish

- Show the holding client's name in session-in-use errors.

### Bug Fixes

- Fix sessions occasionally remaining occupied after an application crash on macOS and Linux.
- Fix workspace trust failures when Git Bash is unavailable on Windows.
- web: Improved interactions and fixed known bugs.

## 2.3.0 (2026-10-21)

### Features

- Plugin skills are now invoked by qualified name `<pluginID>:<skillName>`, so same-named skills from different plugins no longer shadow each other; bare-name invocation no longer works.
- When the same session is open in multiple clients, sending a message from another client now shows an occupancy prompt, with options to retry or cancel.
- A session title is now generated automatically after the first turn and shown as the terminal window title.
- Switching models mid-session now shows a confirmation dialog: start a new session, compact and continue, or continue directly.
- Remote control now supports streaming, and the limit is raised from 10 MiB to 100 MiB.

### Polish

- `/compact` now queues while the agent is busy instead of failing with an error.
- The session rating toggle moves from tui.toml to config.toml.
- `dangerous_command_guard = false` now disables all built-in confirmation guardrails, not only dangerous commands.

### Bug Fixes

- Hooks now run in the session's project directory instead of the server startup directory.
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 2.2.0 (2026-10-14)

### Features

- Add an opt-in NotifyUser progress update feature (off by default): new sessions can show the agent's mid-turn progress updates. Enable it in the TUI `/experiments` panel.
- Add `kimi app [path]` to open a new desktop chat in the current or specified directory.
- Add sticky user message summaries in fullscreen mode: when a user message scrolls out of view, a one-line summary stays on screen, and clicking it jumps back to the original message. Fullscreen mode is enabled via the TUI mode setting in `/settings`, or `tui_mode = "fullscreen"` in `~/.kimi-code/tui.toml`.

### Polish

- Replace user skill cards with highlighted prompts, and support Ctrl-S for skill prompts.
- Tower mode: a message sent while the agent is running aborts the in-progress turn and runs as its own turn.
- Show a "Shutting down" status hint while shutdown hooks run during exit; press Ctrl+C during that window to force an immediate exit instead of waiting for the hook timeout.

### Bug Fixes

- Fix shifted turns, lost replies, and out-of-place rendering in sessions where a UserPromptSubmit hook injects text; hook JSON output without a "message" field is no longer added to the conversation.
- Remove the never-implemented `executor = "kaos"` option from MCP stdio server configuration; configs using it now fail validation at load time.
- Cron tasks from the source session no longer fire inside a forked session.
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 2.1.1 (2026-09-24)

### Polish

- Revert filesystem watchers for config and workspace files to on by default. Set `[watch] enabled` to `false` or `KIMI_CODE_WATCH=0` to keep them off. See [`watch`](../configuration/config-files.md#watch) for details.

### Bug Fixes

- Roll back some of the overly defensive changes in 2.1.0.

## 2.1.0 (2026-09-23)

### Features

- Add an experimental fullscreen mode toggle for the TUI. Enable it via the TUI mode setting in `/settings`, or set `tui_mode = "fullscreen"` in `~/.kimi-code/tui.toml`; it takes effect after restarting Kimi Code.
- In fullscreen, click a folded block to open or close it.
- Add a clickable "Jump to bottom" indicator to the fullscreen TUI.

### Polish

- Reduce the CLI's startup time and memory usage.
- Turn off filesystem watchers for config and workspace files by default. Set `[watch] enabled` to `true` or `KIMI_CODE_WATCH=1` to turn them back on. See [`watch`](../configuration/config-files.md#watch) for details.

### Bug Fixes

- Harden workspace security: block file tools from accessing files outside the working directory through symlinks, apply project-local configuration only after the workspace is trusted, block repository git configuration from executing commands during background git operations, and reject additional directories that resolve to the home directory or filesystem root.
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 2.0.2 (2026-09-19)

### Polish

- The agent no longer assumes the current working directory is the project root.

### Bug Fixes

- Fix compaction failing after switching to a model with a smaller context window.
- Fix new messages occasionally landing at an old position in the conversation after resuming a session.
- Fix a message sent while the agent was running sometimes appearing twice in the chat.
- web: Improved interactions and fixed known bugs.

## 2.0.1 (2026-09-18)

### Polish

- Remove the system-prompt rule that forbade all file access outside the working directory.
- Providers can read their API key from a named environment variable via [`api_key_env`](../configuration/providers.md) in `config.toml`.
- Stop workspace file watchers from scanning an unbounded project root, and add `[watch] enabled` / `KIMI_CODE_WATCH` to disable watching entirely. See [`watch`](../configuration/config-files.md#watch) for details.
- Stop asking for approval of bash commands that cannot be statically analyzed in Ask When Needed permission mode.
- Rename the `kimi install-app` subcommand to `kimi install-desktop`; the old name keeps working as a hidden alias.

### Bug Fixes

- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 2.0.0 (2026-09-17)

### Features

- Add the `/desktop` slash command (alias `/install-desktop`) and the `kimi install-app` subcommand.
- Render mermaid code blocks as diagrams in the terminal; turn it off under `/settings` → Mermaid diagrams, or set `mermaid = "off"` in the `[markdown]` section of tui.toml.

### Polish

- The built-in browser plugin now appears as "Kimi Browser Extension" in the plugins panel, marketplace catalog, and docs, matching the product rename.

### Bug Fixes

- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 0.43.1 (2026-09-15)

### Features

- Add native clipboard support on Linux X11, so copying from the TUI no longer depends on the terminal's OSC 52 support.

### Polish

- Reduce event-loop stalls and GC churn in sessions with many concurrent subagents.

### Bug Fixes

- Fix pressing Ctrl+C while subagents are running exiting the whole CLI instead of just interrupting the subagents.
- Fix progressively slower rendering on each round of large agent swarm runs.
- Fix memory not being released when subagent scopes are disposed.
- Fix tower mode mistaking newly spawned agents for previous sessions' roster entries.
- Stop returning deleted sessions from global search before the search index catches up.
- Fix link colors in wrapped markdown tables and `@` file-completion ordering.

## 0.43.0 (2026-09-14)

### Features

- web: AI session titles are now always on — a title is generated after the first turn and can be regenerated from the rename field, with no experimental flag required.
- Delete sessions from the session picker: press Ctrl+X on a session, then y to confirm.
- Add `-y, --yes` to `kimi upgrade` (alias `kimi update`) to skip the confirmation prompt and install the update directly.
- Add the `loop_control.compaction_max_attempts` config option to set the maximum total attempts for a failing compaction request (default 5). See [`loop_control`](../configuration/config-files.md#loop-control) for details.

### Polish

- Skip the confirmation prompt for rm -rf commands that target only /tmp or /temp paths.
- Allow steering messages to interrupt waits for background tasks.
- Goal time budgets no longer count time spent with the session closed, and the 24-hour limit is removed.
- Add the `KIMI_CODE_PERMISSION_MODE_REMINDER` environment variable: set it to `0` to stop injecting the auto permission-mode reminders into the model context.

### Bug Fixes

- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 0.42.0 (2026-09-09)

### Features

- Remote Control is now always on; the experimental `KIMI_CODE_EXPERIMENTAL_REMOTE_CONTROL` flag has been removed. See [Remote Control](../guides/remote-control.md) for details.
- web: Support permanently deleting sessions from the session row context menu, with a confirmation prompt.
- Add read-only tools to the `/btw` side agent.
- web: Preview images and videos in a reorderable media rail in the composer, mention them in the text on demand, and keep the previews after queueing and sending.
- Accept HEIC, HEIF, and BMP images in prompt attachments and `ReadMediaFile` when the model is served by Kimi.

### Polish

- Collapse finished tool calls in the transcript to a header plus one marked outcome row: short output is shown whole, hidden output is counted (`N more lines`, `+N more`) and revealed by `Ctrl-O`, which the footer advertises while it is available.
- Upgrade the default thinking effort to the recommended level for eligible users.
- The subagent model pool (`[secondary_model]`) is now always on; the experimental secondary-model flag and the `KIMI_CODE_EXPERIMENTAL_SECONDARY_MODEL` opt-out have been removed.
- Add configurable character limits and resumable long-line file reads without repeated output truncation; see [`read`](../configuration/config-files.md#read) for details.
- The minidb session-index read model and global search worker are now always on; the experimental flags have been replaced by the `[database]` config section and the `KIMI_CODE_PERSISTENCE_MINIDB_READMODEL` / `KIMI_CODE_SEARCH_WORKER` env vars; see [`database`](../configuration/config-files.md#database) for details.

### Bug Fixes

- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 0.41.0 (2026-09-04)

### Features

- web: Add tower multi-agent collaboration mode (experimental), enabled via the `/tower` command or the composer plus menu; `/tower` supports specifying a base branch (e.g. `/tower add-new-feature`).
- web: Add selection annotation — select text in messages, file previews, the diff and per-turn changes panels, or the terminal to add a comment or quote it into the chat.
- CLI: Add a session rating prompt that invites you to rate the session at appropriate times above the input box.

### Polish

- Auto permission mode no longer blocks dangerous commands and commands that cannot be statically analyzed.
- Remind the model of its context budget before automatic compaction, and after compaction point it at the session's event log for exact details.
- web: Rename the three permission modes to Always Ask / Ask When Needed / Never Ask and update their descriptions; switching to Ask When Needed or Never Ask permission mode now warns that files may be modified or deleted directly in that mode.
- web: Esc no longer closes the right detail panel.
- web: Restyle Bash commands in the right-side panel in terminal style.
- Deliver background question answers to the agent directly instead of via a saved output file.
- Subagent final messages under 200 characters are no longer bounced back for expansion.

### Bug Fixes

- Fix print mode (`kimi -p`) losing session records when the run exits on an error or a termination signal.
- Fix print mode (`kimi -p`) ignoring the `KIMI_DISABLE_TELEMETRY` environment variable.
- Tower mode (experimental): fix tower mode never starting when enabled through `[experimental] tower = true` in config.toml instead of the environment variable, and make `/tower` work in directories that are not git repositories; enablement errors now name the actual blocker.
- Fix background questions being cancelled as soon as the agent finishes its turn.
- Fix resuming a subagent by its agent id after the session is reopened in a new process; the resumed subagent follows the current permission mode and is matched by its own profile in permission rules.
- web: Fix per-turn file change previews showing added/removed lines that never existed and inaccurate line counts when the same file is edited multiple times in one turn; change cards now show only exact line statistics.
- web: Fix the default thinking effort in settings not being settable to the highest level (Max).
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 0.40.1 (2026-09-02)

### Bug Fixes

- Fix the condition for showing the kimi-cli migration prompt.

## 0.40.0 (2026-09-02)

### Features

- web: Add a Plugins panel to Settings for browsing the plugin marketplace and installing, enabling, disabling, and removing plugins.
- web: Support activating multiple skills from a single message.
- Add the `kimi session list` command to list sessions from the command line.
- Tower mode (experimental, `KIMI_CODE_EXPERIMENTAL_TOWER=1`): the agent no longer enters tower mode on its own — turn it on with `/tower on` or `/tower <base-branch>`.
- The subagent model setting (`[secondary_model]`) graduates from experimental to stable.
- Block dangerous shell commands such as shutdown, reboot, or rm -rf in Auto mode, and always ask before running them in Manual and YOLO modes; disable the guard with `[permission] dangerous_command_guard = false` or `KIMI_CODE_DANGEROUS_COMMAND_GUARD=false`.

### Polish

- Preserve comments, key order, and formatting in config.toml when configuration values are updated.
- Remove the workspace restriction on the Bash tool's cwd parameter.
- Default the workspace trust prompt selection to "Trust this folder" instead of "Don't trust".
- The `kimi acp` subcommand no longer honors `KIMI_CODE_LEGACY_FLAG`; it always runs on the default agent engine.
- web: Add a code wrap toggle to the diff panel and streamline its header.

### Bug Fixes

- Honor explicit `[experimental]` config entries over the `KIMI_CODE_EXPERIMENTAL_FLAG` master switch, so a flag set to `false` in config.toml stays off; per-feature `KIMI_CODE_EXPERIMENTAL_<NAME>` variables still override both.
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 0.39.1 (2026-08-28)

### Bug Fixes

- web: Fix switching the permission mode in one session changing it for every session; the permission mode is now scoped per session.
- web: Fix signed-in users without a usable model being wrongly asked to sign in (and getting stuck there on web); the send gate now offers picking or configuring a model instead.
- web: Fix the first IME (or keyboard) character being silently swallowed after clicking the composer placeholder.
- web: Fix attachments in a newly created session still showing as uploading after the upload has finished.
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 0.39.0 (2026-08-27)

### Features

- Add Remote Control as an experimental feature for accessing a local web session remotely. Enable it with `KIMI_CODE_EXPERIMENTAL_REMOTE_CONTROL=1`, then run `kimi rc`, `kimi web --remote-control`, or `/remote-control` to start it.
- Add experimental tower mode for multi-agent orchestration; set `KIMI_CODE_EXPERIMENTAL_TOWER=1`, then run `/tower on` and `/tower <objective>` to start.
- Add an optional `fork` parameter to subagent and swarm tools that starts the subagent with a snapshot of the calling agent's conversation history; set `KIMI_CODE_EXPERIMENTAL_SUBAGENT_FORK=1` or `subagent_fork = true` under `[experimental]` in config.toml to enable it.
- web: Allow moving a running foreground Bash command or subagent to the background via the "Move to background" button on the running card.
- web: Add a flat/by-workspace tab to the mobile session list.
- Add the Tencent CloudBase plugin to the curated marketplace.
- Add a dedicated `[swarm] timeout_ms` config option (or the `KIMI_CODE_SWARM_TIMEOUT_MS` env var) for AgentSwarm subagent timeouts, which no longer follow `[subagent] timeout_ms`.

### Polish

- web: Revamp the right sidebar as a multi-tab panel.
- web: Improve composer interaction, including the presentation of file, folder, and media attachments.
- web: Improve mobile UI styling.

### Bug Fixes

- Fix file tools and shell working directories failing to resolve Git Bash paths such as /c/Users or /tmp on Windows.
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 0.38.0 (2026-08-20)

### Features

- Support two OAuth login methods — kimi.ai and kimi.com.
- Add the WaitFor tool: the agent can now wait for a background task to finish within the current turn instead of ending the turn and being re-invoked.
- Add 13 data sources to the official Kimi Datasource plugin — Chinese government data (NDA/NBS) and standards (GB/HB/DB/TT), eight international organization datasets (WHO, FAO, UNSD, ECB, Eurostat, UNICEF, OECD, FRED), Xinhua Finance, and Caixin. Update the plugin from the Official tab in /plugins.
- web: Add a Pin action to the chat header more-menu.

### Polish

- Edit and Write now require reading an existing file before modifying it.
<!-- - Sub-agents no longer spawn their own sub-agents by default; custom agent profiles can still allow it explicitly. -->
- Collapse long `!` shell command output instead of flooding the transcript. Press ctrl+o to expand or collapse it together with tool output.

### Bug Fixes

- Fix config.toml entries being lost when the file had a syntax error or was edited outside the app.
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 0.37.2 (2026-08-19)

### Polish

- web: Settings gains a Lab tab with a new multi-tab sidebar toggle; when enabled, the sidebar shows the Open / Done / Workspaces tabs.
- Make several refinements and internal improvements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 0.37.1 (2026-08-18)

### Bug Fixes

- Fix pasted images and videos failing to reach the model.

## 0.37.0 (2026-08-18)

### Features

- Activate multiple skills in a single prompt. Type `/` after whitespace to insert a skill token.
- The Windows native (single-binary) CLI now supports automatic updates.
- web: The sidebar gains Open / Done / Workspaces tabs, and sessions can be marked as done.
- web: Add a session management page.

### Polish

- Queue slash skill commands entered while the agent is busy instead of rejecting them.
- web: @-mentioned files, folders, and skills in chat messages now render as icon pills.
- web: The browser tab title now shows the current workspace directory name.
- web: The search dialog now finds workspaces too, and picking a workspace or session result expands the sidebar and scrolls the item into view.
- web: Renamed the Subagent panel to "Background Agent".
- Warn when a typed `/goal` objective exceeds the 4000-character limit, and keep the input if it is rejected.

### Bug Fixes

- Fix Gemini tool-calling sessions failing on follow-up requests.
- web: Fix Ctrl+K in the composer opening session search on macOS — session search now only answers to Cmd+K.
- web: Fix the Background Agent panel showing incorrect task counts and statuses.
- web: Fix pasting a copied folder into the composer failing the upload with a connection error — folders are now skipped instead.
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 0.36.1 (2026-08-14)

### Features

- web: Generate session titles with AI (experimental). Off by default — set `KIMI_CODE_EXPERIMENTAL_AUTO_SESSION_TITLE=1` (or the master flag `KIMI_CODE_EXPERIMENTAL_FLAG=1`) to turn it on.

### Polish

- web: Polish the Plan, Goal, and Swarm toggles in the composer, which now live in the + menu next to the input box.

### Bug Fixes

- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 0.36.0 (2026-08-13)

### Features

- Upgrade the experimental subagent model setting to a model pool: the `[secondary_model]` section can now hold a set of candidate models with descriptions, and the main agent picks from them per spawn based on the task.

  Set `KIMI_CODE_EXPERIMENTAL_SECONDARY_MODEL=1` (or the master flag `KIMI_CODE_EXPERIMENTAL_FLAG=1`) before starting Kimi to enable it.

  Recommended setups:

  - Minimal: run `/secondary-model` in the TUI, or write a single `default_model` line in `config.toml`, to make every subagent run the same model by default; add `force = true` to pin that choice so the main agent cannot override it.
  - Declare a named pool with a one-line scenario description for each alias — the descriptions are what the main agent sees when choosing:

    ```toml
    [secondary_model]
    default_model = "kimi-code/kimi-for-coding-highspeed"
    [secondary_model.models]
    "kimi-code/kimi-for-coding-highspeed" = "Fast and cheap — good for daily refactoring, code explanation, and small edits."
    "kimi-code/k3" = "Strong at complex reasoning and deep debugging — pick it for hard problems."
    ```

  See the [subagent model pool docs](https://moonshotai.github.io/kimi-code/en/configuration/config-files.html#subagent-model-pool) for details.
- Add an experimental fullscreen TUI mode. Set the `KIMI_CODE_TUI_FULL_SCREEN=1` environment variable to enable it.
- Support rendering LaTeX math formulas (`$…$` / `$$…$$`) in TUI messages as Unicode formulas.

### Bug Fixes

- Show project MCP launch targets in the workspace trust prompt, default to declining trust, and resolve `fd` and `stty` binaries to absolute paths so untrusted workspaces cannot plant bare-name executables before confirmation.
- Fix sessions failing with a provider 400 error on every follow-up request after a turn is interrupted while the model is still thinking, on strict OpenAI-compatible providers (e.g. DeepSeek).
- Fix Ctrl+C being ignored during automatic retries of failed API requests.
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 0.35.0 (2026-08-12)

### Features

- Add the Modern Web Guidance plugin to the bundled plugin marketplace. Run `/plugins` and select Modern Web Guidance to install it.
- Show the live work progress of background subagents in the `/tasks` panel.

### Bug Fixes

- Fix coder subagents spawning further subagents by default.
- Fix the token counts reported after compaction reading far below the real context size; they now match the numbers shown while the session runs.
- Fix two binary-planting risks on Windows.
- Fix several known issues and make various refinements. See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.

## 0.34.0 (2026-08-06)

### Features

- web: Add a flat view to the sidebar session list.
- The Kimi Computer Use plugin now supports Windows x64 — install it from `/plugins`.
- Show a cache-expiry reminder when resuming or sending after a long idle. Set [`cache_expiry_hint`](https://moonshotai.github.io/kimi-code/en/configuration/config-files.html#tui-toml) to `false` to disable it.

### Polish

- web: Subagent tasks show their model and thinking level.
- web: Show a failure card with one-click resume when a model request fails.
- web: Show retry progress (attempt N of M) in the working status during automatic retries.
- Show browser extension links and activation steps after installing Kimi WebBridge.

### Bug Fixes

- Fix UTF-16 LE/BE text files (with or without a BOM) failing to load.
- web: Fix attachments being dropped when sent with a skill command.
- web: Fix the model picker overflowing the screen when many models are available.
- web: Fix a file path with spaces opening the Documents folder instead of the file on Windows.
- web: Fix the thinking level resetting to the model default when a new session starts with a skill command.
- web: Fix manually cancelled sessions showing an error marker in the sidebar; it now appears only when the last turn failed.
- web: Fix IME composition while renaming a session — Enter and Esc no longer act mid-composition.
- web: Fix dragging to select text while renaming moving the whole list item.
- web: Fix the background-tasks and todos pills jumping to the top when the plan approval dialog expands.
- web: Fix the chevron direction on the "show less" button of the changed-files summary card.
- Fix `kimi -p` exiting before background tasks and subagents finish.
- `/feedback` now works for signed-in users on any model; signed-out users see the sign-up page and GitHub Issues links.
- Fix removing an MCP server breaking open sessions: its tools stay visible but calls fail with a removal notice.
- Fix the last turn's outcome being lost across server restarts — failed turns now stay flagged in session lists and resumed sessions.
- Fix resumed sessions showing background-task completion as raw protocol text instead of a status card.

## 0.33.0 (2026-08-05)

### Features

- Add Kimi Computer Use and Kimi WebBridge as built-in official marketplace entries in the v2 CLI. Installing from `/plugins` sets up the latest managed runtime and plugin together, reports incomplete manual steps, and supports retrying interrupted setup.
- web: Add and manage custom providers in settings.
- web: Pin sessions to the top of the sidebar.
- web: Set an emoji for the session title.
- web: Show the signed-in account and plan usage.
- Add /bug as an alias for the /feedback slash command. Type /bug to submit feedback.

### Polish

- Ask whether to trust the current folder on startup.
- `/fork` no longer switches to the forked session: the current session stays active and its background tasks keep running. Find the fork in `/sessions`.
- web: Overhaul the UI/UX and fix known issues.
- Start the interactive TUI without creating a session.
- Rename the partner plugin marketplace tab to Curated and clarify that it contains third-party plugins from Kimi partners.

### Bug Fixes

- Fix all tool calls failing with spawn EBADF on macOS when a skill folder contains a very large file tree.
- Fix MCP OAuth re-authorization always failing with "Invalid redirect URI"; the stale client registration is now dropped and re-created with the current callback URI.
- Ensure the first request waits for MCP startup to finish while the interface still opens immediately.
- MCP tool results now surface the spec-defined `structuredContent` field and `_meta` server metadata to the model instead of silently dropping them, so servers that return their machine-readable contract in these fields work the same as on other MCP hosts.
- Fix built-in capability availability and installed status in `/plugins`, preserve legacy WebBridge skills as backups during updates, and prevent Computer Use updates from duplicating or disconnecting MCP servers.

### Refactors

- Run the CLI surfaces (interactive TUI, `kimi -p`, `kimi acp`, `kimi export`, `kimi provider`) on the agent-core-v2 engine by default. Set `KIMI_CODE_LEGACY_FLAG=1` to fall back to the legacy engine.

## 0.32.0 (2026-08-04)

### Features

- Add four hook events: `TurnStarted`, `UserPromptQueued`, `TaskStarted`, and `SessionHeartbeat`. Configure them under `[[hooks]]` in `config.toml` — see [Hooks](https://moonshotai.github.io/kimi-code/en/customization/hooks.html) for details.

### Polish

- Rename two `[loop_control]` keys: `max_retries_per_step` → `max_attempts_per_step` and `max_steps_per_run` → `max_steps_per_turn`; the old keys stop working with a rename warning at startup — see [loop_control](https://moonshotai.github.io/kimi-code/en/configuration/config-files.html#loop-control).
- Add a `[token_counting]` config section: when a provider doesn't report token usage, switch the context-size display to local estimates — see [token_counting](https://moonshotai.github.io/kimi-code/en/configuration/config-files.html#token-counting).

### Bug Fixes

- Fix answers to interactive question prompts being rejected when the model provider returns tool call IDs containing colons (some OpenAI-compatible gateways).
- Fix automatic context compaction getting stuck retrying an oversized request until it fails.
- Fall back to the built-in models.dev catalog snapshot when the public catalog is unreachable, so importing a known provider still works offline or in blocked networks.
- Fix the context window limit showing as 0 when no model is configured; it now falls back to the default model.
- web: Fix dark-mode monochrome controls and align the chat composer corner radius with the design system.
- Fix the `/login` already-logged-in confirmation being hard to read; it now uses the success color.

## 0.31.1 (2026-07-31)

### Polish

- Reduce frequent full-screen redraws in the TUI.
- Preserve the assistant's partial output when a turn is interrupted with Esc, and remind the model that the previous turn was deliberately interrupted.
- web: Order permission modes from safest to most permissive across settings surfaces, and fix the swapped yolo/auto risk colors in the status panel and mobile settings.
- web: Enable Monaco-based highlighting for code blocks, and fix line numbers overlapping or drifting out of alignment in fallback-rendered code blocks.

### Bug Fixes

- Fix sporadic "model is not configured" errors when starting kimi web, caused by the background provider-model refresh transiently clearing the model catalog while the first session was being created.
- web: Fix new sessions showing the thinking level (e.g. Max) while the first message actually ran with thinking off.
- web: Make the @ file mention work in a new-session draft, before the first prompt creates the session.
- web: Fix chat code blocks rendering in the proportional UI font at the wrong size after the markdown renderer upgrade, and align the loading fallback with the highlighted block.

## 0.31.0 (2026-07-30)

### Features

- Support Markdown-defined custom agents on agent-core.
- Add the /secondary_model slash command to configure the secondary model used by subagents (experimental; enable it in /experiments first).
- Plugins can contribute custom agents, discovered automatically and available for sub-agent delegation.
- Plugins can contribute system prompt instructions through `systemPrompt` or `systemPromptPath` in `kimi.plugin.json`.

### Bug Fixes

- Remove the blocking `block`/`timeout` wait from the TaskOutput tool so checking a background task can no longer stall the conversation; it now always returns an immediate snapshot, and completion still arrives via automatic notification.
- Fix sessions missing from the session picker when their cached metadata predates the archived flag.
- Fix request headers not being passed correctly on some requests.

## 0.30.0 (2026-07-29)

### Features

- Add a customizable footer status line, configured via `[status_line]` in `tui.toml`.

### Polish

- Show a quota note after installing official plugins that bill against plan quota (such as Kimi Datasource).
- Show a notice when an official plugin used in the session has an update available — run /plugins to update.
- Remove the 50 MB size limit on file uploads to the built-in server.

### Bug Fixes

- Fail fast when account quota or balance is exhausted instead of silently retrying for ~3 minutes.
- Stop the turn after repeated invalid tool calls instead of retrying indefinitely.
- web: Fix garbled line numbers in code blocks.

## 0.29.2 (2026-07-27)

### Bug Fixes

- Fix goal pursuit pausing when a goal turn hits the per-turn step limit (`loop_control.max_steps_per_turn`).
- Fix messages sent during goal pursuit being rejected.
- Fix /undo to restore conversation history, todo lists, plan mode, and task notifications consistently.
- web: Fix copying selected chat text over plain HTTP overwriting the clipboard with an event placeholder.

## 0.29.1 (2026-07-24)

### Features

- Add global default MCP server timeouts in `config.toml` and env vars.
- Add environment variables to configure the web search and web fetch services without OAuth login.
- Add experimental secondary-model bindings for newly spawned subagents, including per-agent model preferences and subagent-only model overrides.

### Bug Fixes

- Fix loss of thinking content with OpenAI-compatible endpoints that return reasoning under a different field name (e.g. newer vLLM).

## 0.29.0 (2026-07-22)

### Features

- web: Support defining agents in Markdown files, declaring system prompt, name, description, and tool permissions. [Details](https://moonshotai.github.io/kimi-code/en/customization/agents.html#agent-file-format)
- web: Permanently override the main agent's system prompt with SYSTEM.md. [Details](https://moonshotai.github.io/kimi-code/en/customization/agents.html#overriding-the-main-agent-s-system-prompt-with-system-md)
- web: Globally enable or disable tools across all sessions via config.toml. [Details](https://moonshotai.github.io/kimi-code/en/configuration/config-files.html#tools)
- Videos attached to a prompt now reach the model together with the prompt, with no extra tool round trip.
- Support selecting a thinking effort level from ACP clients.
- Add environment variable overrides for agent loop and background task limits.

### Polish

- Import many more providers from the models.dev catalog.
- Improve TUI performance and resume speed for long-running sessions.
- Reconnect a dropped MCP server connection automatically when one of its tools is called, and retry the call once.
- Remove red coloring from syntax highlighting in code previews and markdown code blocks.
- Add a reminder for third-party install sources to use the official installer in the update prompt.

### Bug Fixes

- Fix sessions getting stuck with a provider "message must not be empty" error after a content-filtered response.
- Fix cancelled model requests being wrapped as retryable provider errors.
- Fix thinking levels being offered for models that do not support them.
- Fix config environment overrides being persisted into config.toml while the env var is set.
- Send the session prompt cache key to OpenAI and OpenAI Responses providers.
- Fix ReadMediaFile failing on videos when the provider has no file upload channel.
- Fix goal mode continuation prompts leaking into the transcript when resuming a session.
- web: Show transparent images over a checkerboard canvas.
- Remove references to the non-existent `kimi resume` command from the scheduled-task tool descriptions.

## 0.28.1 (2026-07-20)

### Features

- Allow ACP sessions to start with configured non-OAuth model credentials instead of requiring terminal login.

### Polish

- Run web servers foreground-only end to end: the /web slash command now always starts a new server, and the `kimi web kill` / `kimi web ps` subcommands are removed — foreground servers stop with Ctrl+C. `kimi server kill` remains as a deprecated fallback that only stops servers started by a version before 0.28.0.

### Bug Fixes

- Fix running subagents not observing permission mode switches made after they started.

## 0.28.0 (2026-07-20)

### Features

- **Breaking:**
  - The `kimi server` command tree is deprecated; use `kimi web` instead.
  - `kimi web` now runs in the foreground of the current terminal and opens the browser; stop it with Ctrl+C.

### Polish

- Thinking effort persists only levels below the model's top tier (max).
- web: Add a note in the model switcher that switching models or thinking effort invalidates the existing prompt cache.

### Bug Fixes

- Correct the YOLO and Auto permission mode descriptions: YOLO auto-approves tool actions but the agent may still ask questions, while Auto is fully autonomous and never asks.
- Fix the web backend ignoring symbolic links when loading AGENTS.md files and reading files.

## 0.27.0 (2026-07-17)

### Features

- Add the /copy slash command to copy the last assistant message to the clipboard.
- Using an API key for Kimi coding models now also fetches the latest model list automatically.

### Polish

- OAuth connection errors now include the underlying network cause (DNS, refused connection, TLS, or timeout) instead of a bare "fetch failed".

### Bug Fixes

- Fix repeated request rejections after an interrupted model response.
- Fix the built-in URL fetch tool's network safeguards: crafted domains and redirect chains can no longer reach loopback or internal network services.
- web: Fix LaTeX formulas rendering as garbled overlapping text when the web UI is accessed over the network.
- web: Fix queued messages silently re-sending previously uploaded files when a session is reopened.
- web: Remember the thinking level per model, fixing an empty, unresponsive thinking picker when the model doesn't support the stored level.
- web: Fix duplicate workspace groups on Windows when the same folder is opened with different path spellings; its sessions now list under one merged group.
- Fix AGENTS.md files installed as symbolic links being ignored by the web backend.
- Fix Esc and Ctrl+C cancelling compaction instead of closing an open /btw panel.
- Fix whitespace-only thinking content rendering as a blank line in the transcript.
- Fix `/export-debug-zip` and `kimi export` overwriting the previous ZIP on repeated runs for the same session; the default filename now includes a timestamp.

## 0.26.0 (2026-07-16) Say hi to the BIIIG DAY!

### Polish

- Expand the coder subagent tool set to include background tasks, todo lists, plan mode, skill invocation, and nested agents, mirroring the main agent's capabilities.
- Warn in the `/model` and `/effort` pickers that switching invalidates the existing prompt cache, and hint to use `/new` to avoid extra token costs.
- web: Refresh the model catalog for all providers when opening the model picker, so newly available models always show up.
- Optimize the unit formatting of the context usage display.

### Bug Fixes

- Fix a resumed session being marked as just updated and jumping to the top of the session list without any new activity.
- Fix the context size indicator under-reporting the model's actual context usage.
- Fix Kimi-provider models routed through the Anthropic protocol incorrectly showing reasoning effort options.
- Honor an explicit thinking "off" on OpenAI-compatible (chat completions) providers.
- Report when users stop tasks and preserve other stop reasons in model context.
- Fix a race where resuming a background subagent right after it was manually stopped could fail with an "already running" error.
- Replay empty thinking content verbatim instead of substituting a placeholder space on Anthropic-compatible and Kimi preserved-thinking endpoints.
- Keep legacy migrations idempotent across multiple Kimi homes and report damaged or unmapped sessions instead of silently skipping them.
- web: Fix the sidebar resize handle being covered by the chat composer background.

## 0.25.0 (2026-07-16)

### Features

- web: Attach any file type in chat — files can be dropped anywhere in the window, and sent files, images, and videos show as chips in the message bubble.

### Polish

- web: Show full diagnostics for model request failures.
- Apply official Anthropic effort profiles and a 128k output fallback for unknown models.

### Bug Fixes

- Fix the web server bearer-token check being bypassed by percent-encoded API paths, which allowed unauthenticated access to every API route.
- Fix the session filesystem API following symlinks that point outside the workspace, which allowed accessing host files beyond the session directory.
- web: Keep session activity indicators in sync with agent work and prevent duplicate streamed content after session activation races or LLM retries.
- Fix custom-named models on Anthropic-compatible providers starting new sessions with thinking effort off and not showing the thinking control in ACP clients.
- Honor adaptive_thinking = false on Anthropic-compatible models by omitting the effort parameter from requests.
- web: Fix the Content-Security-Policy on non-loopback server binds blocking the web UI's theme bootstrap script and bundled fonts.
- Fix sessions failing to be created when the workspace directory is given through a symlink.
- Fix the CLI exiting unexpectedly when reading an image from the clipboard fails; it now falls back to pasting text.
- web: Fix completed background subagents losing their final output after a session reload.
- web: Fix Enter not confirming modal confirmation dialogs in dev builds.
- web: Fix a background subagent showing up as two identical rows in the agents dock panel during streaming.
- Fix the diagnostic log missing the actual error when the CLI exits unexpectedly.

## 0.24.2 (2026-07-15)

### Features

- Add a builtin `/check-kimi-code-docs` skill that automatically answers Kimi Code product questions with official-docs sources.

### Polish

- Align `kimi -p` behavior across engines: `print_background_mode` and `print_max_turns` now apply, and `/goal` runs stay alive until the goal finishes.
- `kimi -p` now stays alive by default while background tasks are pending, with no effective wait or turn limit, and feeds each completion back to the agent. Set `print_background_mode = "exit"` or `"drain"` to restore the old exit-after-one-turn behavior.
- `kimi -p` background tasks and subagents no longer time out by default (interactive mode is unchanged); restore limits with `[background] bash_task_timeout_s` or `[subagent] timeout_ms`.
- Subagent timeout now defaults to 2 hours everywhere; override with `[subagent] timeout_ms` or `KIMI_SUBAGENT_TIMEOUT_MS`.
- The per-step LLM retry limit is raised from 3 to 10 attempts, so transient provider failures (429 / overload) are retried before a turn fails; tune with `loop_control.max_retries_per_step`.
- Workspaces now stay in sync: new sessions register automatically, missing workspaces are restored at startup, and removed ones stay removed.
- `kimi web` now logs failed requests and key operations so daemon issues are easier to diagnose.
- web: AgentSwarm cards now stay expanded while subagents are still running.
- web: Minimized plan review and question cards now use an upward chevron for expand.

### Bug Fixes

- web: Fix mobile layout on iOS, including the composer, safe areas, and toasts.
- Fix new sessions not opening in older CLI versions.
- Fix completion notifications firing early when a subagent finished while the main turn was still running.
- Fix the web UI showing the wrong CLI version.
- Fix Gemini tool call IDs colliding across turns and merging swarm runs into one card.
- web: Show server error details when actions like stopping or archiving a session fail.
- web: Fix long responses stalling after the tab was backgrounded.
- web: Fix code block copy buttons over plain HTTP.
- web: Keep loaded sessions visible when the session list fails to reload.
- web: Restore the AgentSwarm member list after a page refresh.
- web: Fix session titles not generating when the first message is a slash command.
- web: Show each message's actual send time after reloading a session.
- Fix several goal-mode issues around budgets and turn limits, pausing and resuming, crash recovery, final status messages, and invalid persisted goal records.
- Fix replaced goals being able to affect the new goal's budget, and reject subagent goals consistently.
- Correct the guidance shown when a goal cannot be paused or resumed.

### Refactors

- Rename the dynamic tool loading capability from `select_tools` to `dynamically_loaded_tools`; behavior is unchanged.

## 0.24.1 (2026-07-14)

### Bug Fixes

- Fix Kimi sessions getting stuck when preserved-thinking history contains an empty reasoning step.
- Fix built-in tools being unavailable when the model provider becomes ready after the session starts.
- Fix Thinking effort routing: non-Kimi providers now preserve configured values, while Kimi models validate runtime selections and fall back safely during model resolution.
- web: Align thinking-level handling with the CLI: submit the selected level verbatim instead of silently downgrading it, fall back to the model's own default when nothing was chosen or the model switches, and persist explicit picks as the default for new sessions.
- Preserve goal completion summaries and show untyped LLM errors without an internal error-code prefix in step interruption events.

### Polish

- web: Show just the level name (e.g. Max) in the model pill instead of "thinking: max".

## 0.24.0 (2026-07-14)

### Features

- web: Add session export: run `/export` or pick Export session from a session's more menu to download the session and troubleshooting logs as a ZIP (limited to 64 MiB).
- Move foreground Bash commands that hit their timeout to the background instead of killing them, so long-running commands survive the timeout and report back on completion. Set `bash_auto_background_on_timeout = false` under `[background]` in config.toml to restore the kill-on-timeout behavior.

### Polish

- web: Refine goal mode controls with animated strip interactions, budget-aware progress, and design-system cancellation confirmation.
- On session close, background tasks are now asked to stop and given a grace period before being force-stopped.
- Rewrite repeated-tool-call reminders to redirect the agent toward a different action instead of prohibiting the call.
- Optimize the TaskOutput tool prompts to discourage blocking waits on background tasks.
- Send the kimi-code-cli User-Agent on provider registry (api.json) and model catalog fetches, so registries can identify the client version.
- Log a warning when a skill fails to parse instead of silently dropping it, and fix skill scan results not being reported.

### Bug Fixes

- Prevent oversized image reads from poisoning sessions; sessions that already failed with request-too-large errors now recover automatically.
- Fix session fork losing everything except the conversation log: forked sessions now carry over media attachments, plan files, background task output, and cron tasks, and a failed fork no longer leaves a broken copy behind.
- web: Fix several session rendering glitches when reopening, reconnecting, or resyncing a session, including the context usage indicator dropping to 0, duplicate user message bubbles, and duplicated text in multi-step turns.
- web: Fix uploaded images failing to display when connecting to the server over a non-localhost address.
- web: Continue blocked goals after the user resumes them from the goal controls.
- web: Fix the AgentSwarm member list disappearing after a page refresh while subagents are still running.
- web: Fix the goal card disappearing after a page refresh while a session goal is active.
- web: Fix the workspace picker menu sizing too narrowly for its content.
- web: Recover transient subagent rate limits without surfacing them as session errors.
- Fix Bash auto-detection on Windows failing when git comes from a native MSYS2 toolchain (ucrt64/clang64/clangarm64).
- Fix OAuth login hanging after browser authorization when the provider configuration changes during sign-in.
- Show the provider's actual rejection message instead of a misleading re-login prompt when an OAuth-managed model keeps returning 401 after a token refresh.
- Fix providers without a configured `base_url` being rejected: anthropic/openai and other protocol providers now fall back to their official default endpoints again.
- Fix MCP tools being unavailable on the first turn after session startup.
- Fix pasted media and images being dropped from `/skill` and plugin command arguments, and when steering with `Ctrl-S`.
- Fix empty reasoning blocks being dropped across providers, which broke multi-step tool calls.
- In auto permission mode, plan exits are now marked as auto-approved instead of user-reviewed, so the agent no longer mistakes the approval for a user signal to start executing.
- Fix background tasks being lost or wrongly marked as lost when resuming sessions.
- Fix server shutdown sometimes leaving a stale instance file behind.

### Refactors

- `kimi web` now runs on the reworked agent engine by default.

## 0.23.6 (2026-07-12)

### Polish

- web: Let wide Markdown tables grow beyond the reading column up to 1040px, scrolling horizontally inside the table when wider.
- web: Keep the server access token for up to 7 days across tab close and browser restarts, instead of asking for it again with every new tab.
- web: Add workspaces by typing an absolute path directly in the workspace picker's search box, with live validation and completion suggestions.
- web: Auto-enable the default thinking effort when switching to a model that supports effort levels in the web UI.
- Recognize the `support_efforts` and `default_effort` fields when importing a custom registry, so thinking effort levels are available for those models.
- Update the WebBridge install page link opened from the `/plugins` panel.
- Add a `subagent.timeout_ms` config option (or the `KIMI_SUBAGENT_TIMEOUT_MS` env var) to control how long a single subagent may run before timing out; the default is raised from 30 minutes to 2 hours.
- Add a print-mode background policy: set `[background].print_background_mode = "steer"` to keep `kimi -p` alive across background-task completions, so the main agent can be steered into follow-up turns.

### Bug Fixes

- web: Fix sessions getting stuck in a sending state after a reconnect; turns that finish while the connection is down now stop the spinner and let the next message send normally.
- web: Fix the first visit after starting or updating the web UI bouncing to the login page when the initial auth check fails; the connecting screen now stays up, shows the connection error, and retries.
- Keep `kimi -p` runs alive after a turn ends while a goal is still active or a cron task is pending, so goal continuations and cron fires run their turns instead of being cut off when the main turn finishes.
- Treat a dismissed question prompt as the user choosing not to answer, instead of implicitly selecting the recommended option.
- web: Fix ReadMediaFile results rendering as plain tool cards instead of images after resuming or reloading a session.
- web: Fix the chat view jumping downward while scrolling through conversation history.
- web: Fix the model dropdown showing checkmarks on same-named models from other providers; the current model is now matched by its unique model id.
- web: Fix sidebar lag with many sessions by removing repeated session list scans during rendering.

### Refactors

- Rename the dynamic tool loading model capability from `select_tools` to `dynamically_loaded_tools`.

## 0.23.5 (2026-07-10)

### Polish

- Retry provider 429, overload, and other transient errors more reliably, honoring the server Retry-After delay, and surface retries in `-p --output-format stream-json`.

### Bug Fixes

- Stop unsupported image formats (AVIF, BMP, TIFF, ICO, …) from breaking sessions at every entry point — including remote image URLs and images mislabeled by a tool — and recover an already-stuck session by dropping the offending image and retrying, so one such image can no longer make every later request fail.
- web: Fix the "Turn finished" desktop notification and completion sound firing twice per turn.
- web: Hide the internal image-compression note so it no longer renders as user message text.

## 0.23.4 (2026-07-10)

### Features

- web: Add notifications when a tool needs approval, and improve notification reliability.

### Polish

- web: Polish the chat UI with Inter typography, localized labels, and tighter composer and menu styling.
- web: Polish the session sidebar layout, colors, icons, and typography.
- Display the Extra Usage (fuel pack) balance in the `/usage` and `/status` commands.
- Add a Kimi WebBridge entry to the Official tab of the `/plugins` panel that opens the WebBridge install page in your browser.

### Bug Fixes

- Keep image-heavy sessions within provider request-size limits: oversized images (model-read and pasted, including WebP) are downscaled and compressed, HEIC/HEIF reads are refused with a platform-matched conversion command instead of poisoning the session, and an HTTP 413 request-too-large now recovers automatically — the request and `/compact` retry with older media replaced by text markers. The limits are configurable via `[image]` in `config.toml` (or `KIMI_IMAGE_*` env vars), and each core keeps its own settings so reloading one client's config no longer changes another client's compression.
- Fix resuming sessions whose original working directory no longer exists.
- Fix prompt-mode goals so they run until completion and report invalid goal commands before sending prompts.
- web: Fix an occasional "another turn is active" error when sending the first message of a new conversation, and show a starting state while it is being sent.

## 0.23.3 (2026-07-08)

### Bug Fixes

- Fix a misleading "OAuth login expired" message shown when a model is not available for the current account.

## 0.23.2 (2026-07-08)

### Features

- Add the Vercel plugin to the bundled plugin marketplace. Run `/plugins` and select Vercel Plugin to install it.

### Bug Fixes

- Fix `kimi -p` runs exiting with code 0 when a turn fails.
- Prevent autonomous goals from being paused by model-reported status updates.
- Count the turn that starts an autonomous goal toward its turn budget.
- Raise the image downscale cap from 2000px to 3000px, and fix swapped width/height for EXIF-rotated (portrait) photos in compression captions and media read notes so region readback coordinates map correctly.
- web: Fix the connection error toast lingering after the WebSocket reconnects when returning from the background.
- Fix console windows flashing on Windows each time a hook runs.

### Polish

- web: Redesign the scheduled reminder UI.
- web: Show session skills in the slash menu as `/skill:<name>` so they are distinguishable from built-in commands; typing the bare skill name still works.
- web: The composer model switcher switches the active session's model as before and additionally bumps the global default model, so new sessions inherit the choice.
- web: Press Enter to confirm in archive and other confirmation dialogs.
- Tighten goal-mode guidance for blocked and complete status updates.
- Progressive tool disclosure (`select_tools`, experimental): compaction now discards the loaded tool schemas instead of re-injecting them, and the model re-selects the tools it still needs afterward. A from-memory call to a no-longer-loaded tool is rejected with guidance to select it first. No effect unless the `tool-select` experimental flag and a `select_tools`-capable model are active.

### Refactors

- web: Compile icons at build time so the bundled web UI only carries the icons it renders.

## 0.23.1 (2026-07-07)

### Bug Fixes

- Fix `kimi -p` abandoning background subagents that start late or run long, so their results reach the main agent.
- web: Recover chat streaming after a stale background-tab WebSocket instead of requiring a page refresh.
- Fix some third-party models (e.g. Opus 4.8) falling back to the family default max output tokens; an unrecognized minor now reuses the nearest earlier known version's limit.
- Honor explicit Anthropic `max_output_size` settings instead of clamping them to built-in ceilings.
- Stop showing tool-produced `<system>` metadata in tool outputs; failed tools now show their own error text.
- Fix goal completion and blocked updates to produce one final user-facing outcome summary from the tool result.
- Fix goal startup and queue handling so failed starts restore permission mode and queued goals wait behind new user messages.
- Fix goal token budgets to count model completion tokens and stop without extra continuation steps when the budget is exhausted.
- Fix goal tools being unavailable to the main agent, and return clear messages for invalid goal-control calls.
- Respect the `--skills-dir` flag in interactive mode.
- web: Fix several slash commands and skills not working on the new-session screen: `/goal <objective>` and slash skill activations (for example `/pre-changelog`) silently did nothing, and `/btw [<question>]` opened an empty side chat.

### Polish

- Preserve prior turns' thinking by default on the Anthropic provider (Claude and Kimi's Anthropic-compatible mode), matching the Kimi default. Disable with `[thinking] keep = "off"` or `KIMI_MODEL_THINKING_KEEP=off`.
- Clarify the permission mode descriptions shown by `/permission`, `/auto`, and `/yolo`, and reorder `/auto` and `/yolo` in the command list.
- Show long-running goal wall-clock budget reminders in hours.
- Tighten goal-mode guidance so agents continue reasonable work across turns instead of ending goals prematurely.

### Refactors

- Record a per-request trace in the session wire log, so model requests can be reconstructed for debugging.

## 0.23.0 (2026-07-06)

### Features

- web: Add an Archived sessions page in Settings to browse and restore archived sessions. Open Settings → Archived to find it.
- Add experimental on-demand tool loading (`select_tools`) under the `tool-select` flag: a supporting model loads MCP tools only when needed instead of sending all of them in every request, preserving the provider prompt cache. Off by default and only active on models that declare the `select_tools` capability.

### Bug Fixes

- Fix sessions that exist on disk but were missing from the session list or returned 404 on direct access, by rebuilding the session index at server startup.
- Fix the Bash and Edit tool cards collapsing, jumping, or flickering in height when results stream in or finish with short output, and visually separate the Bash command from its output.
- Fix the input box shifting upward after the slash command menu closes.
- Fix the edit approval preview shown by Ctrl+E to include surrounding context lines, matching the summary panel.
- Fix `@` file completion missing deeply nested files in large projects after adding extra workspace directories.
- web: Fix several web layout and animation glitches: the collapsed sidebar now hides correctly, the chat history no longer replays its entrance animation when opening a session, and tool components no longer jump the conversation when expanded or collapsed.
- web: Fix scheduled-reminder (cron) fires being hidden; they now show as notice cards in the chat.
- web: Fix the end of a reply staying missing after reopening a session.
- web: Fix queued media messages not loading back into the composer and keep attachments when undoing a message.
- web: Keep the composer toolbar from clipping its controls on narrow windows and phones, with the context ring staying visible at every width.
- web: Fix the font size setting so chat text, composer text, and sidebar text follow the selected size.
- web: Fix an almost-invisible composer input caret and a washed-out strikethrough on completed todos.
- web: Show the correct session search shortcut on Windows.
- Fix tool calling with Google Gemini models, including Gemini 3 thinking-signature round-trips across turns.

### Polish

- web: Replace the swarm footer with a single inline tool card that shows live subagent progress and the aggregated result, and keep the swarm progress bar stable after refresh.
- Show compaction summaries in the TUI after compaction. Press Ctrl+O to show or hide the summary.
- web: Render AskUserQuestion answers as a readable option list with the chosen option(s) highlighted, instead of raw JSON.
- web: Show available skills in the composer before a session is created.
- web: Add an Archived sessions entry to the mobile settings sheet and clarify the archive confirmation to mention restoring from Settings.
- web: Show the Kimi icon and clearer titles in desktop notifications.
- web: Align the markdown diff code block with the design system: code text keeps the normal ink colour while the sign and a soft row background carry the change, matching the `~/diff` panel.
- web: Prevent chat text from hyphenating at line breaks and render code without font ligatures.
- web: Drop the stray left indent in the tool-call card body so expanded content aligns with the header.
- Feed AskUserQuestion answers back to the model as question text and option labels instead of positional ids, so the model no longer has to map them back. Question texts must now be unique per call and option labels unique per question; existing clients keep answering with option ids, so no client change is required.
- Keep prior reasoning across turns for Kimi models by default when Thinking is on. Set `[thinking] keep = "off"` to disable.

## 0.22.3 (2026-07-04)

### Bug Fixes

- Wait for background subagents to finish and respond to their results before exiting in `kimi -p`, instead of ending the turn early.
- web: Fix uploaded videos failing to play in the web chat.
- Revert the recent TUI transcript rendering changes to the original upstream behavior and fix related rendering issues.

### Polish

- Add `--dangerous-bypass-auth` and `--keep-alive` flags to `kimi server run`, so the server can run without a token on trusted networks and stay alive past the idle timeout.
- web: Add click-to-enlarge for images uploaded in the web chat. Click an image in a message to open it.

## 0.22.2 (2026-07-03)

### Bug Fixes

- Fix sessions silently dropping later user messages after a turn was interrupted between a tool call and its result.
- Fix requests being rejected by strict providers when the model emits duplicate tool call ids.
- Fix `kimi upgrade` failing on Windows with a spawn error when installing the new version.
- Fix duplicated transcript content appearing in scrollback during streaming.
- Fix compressed-image prompts leaking an internal `<system>` compression note into the visible message and the session title.
- Keep automatic background updates from flashing a console window on Windows.

### Polish

- Have context-compaction notes capture a forward plan for the remaining work — upcoming steps, settled decisions, and foreseeable obstacles — instead of only the immediate next step, so the agent continues more coherently after auto-compaction.
- Enrich PATH from the user's login shell at startup, so shell commands find user-installed tools (e.g. Homebrew's `gh`) even when kimi-code was launched without the full profile PATH.
- Promote the language-matching rule to a dedicated section in the system prompt, so replies and reasoning consistently follow the user's language through long English tool output, while repository artifacts keep project conventions.
- Add a TUI preference to keep rapid multi-line pastes from submitting line by line when bracketed paste is unavailable. Set `disable_paste_burst = true` in `tui.toml` to turn it off.
- Keep subagent cards at a stable height and show a live status spinner with a compact two-row activity window.
- In `kimi -p` runs, wait for background subagents to finish before exiting when `background.keep_alive_on_exit` is enabled. Set `keep_alive_on_exit = true` to let concurrent background subagents complete.

### Refactors

- Record model response ids in session wire logs to make individual model requests easier to trace.

## 0.22.1 (2026-07-02)

### Bug Fixes

- Fix TUI rendering bugs that caused the screen to go blank and the input box to disappear.
- Fix the TUI crashing when the terminal is resized to a very narrow width while the input contains CJK or emoji text.
- Fix the web UI becoming sluggish after opening many sessions.
- Clear the screen fully when starting a new session via /new, /clear, or a session switch.
- Fix web tooltips that could get stuck on screen when their trigger element is removed while open.
- Fix the sidebar session row shifting its title and status badges when hovered.
- Fix the session search dialog showing a horizontal scrollbar for long session titles or snippets.

### Polish

- Improve compaction handoff summaries for more reliable resumed sessions. They now keep the latest intent, key tool results, decisions, open questions, and context to re-check.
- Save shell commands to input history and recall them in bash mode. Press Up on an empty `!` prompt to browse previous shell commands.
- When large images are compressed, tell the model the original and delivered image details. Keep the original image available, and support cropped or full-resolution reads for fine details.
- Refresh the web UI icon set and unify the message copy and undo button hover states and tooltips.
- Let the web sidebar collapse an expanded workspace session list back to its first page.
- Trim redundant and incorrect tooltips in the web UI.
- Show an up arrow on the web composer send button.

### Refactors

- Remove the experimental micro compaction feature and its toggle from the experiments panel.
- Remove duplicate newline-shortcut handling from the prompt editor.

## 0.22.0 (2026-07-02)

### Features

- Automatically compress oversized images before they reach the model, downsampling and re-encoding them to cut vision-token cost and avoid provider image-size errors.
- Add model alias overrides, letting you set model metadata under `[models."<alias>".overrides]` to override provider catalog refresh results.

### Bug Fixes

- Fix plan, swarm, and goal modes being shared across sessions in the web UI; each session now keeps its own toggles.
- Fix the transcript jumping to the top when scrolling up through history during streaming output.
- Release pasted images and streaming timers once they are no longer shown, so memory stops growing in long sessions.
- Fix the terminal being left in raw mode with a hidden cursor and disabled flow control after a crash or abrupt exit.
- Fix an active workspace showing only its five most recent sessions on load, so it now keeps loading older sessions from the last 12 hours.
- Fix the Thinking-by-default setting not taking effect, so new sessions correctly start with thinking enabled.
- Fix spurious errors from the web question, approval, and task actions when the action was already complete, and add loading feedback so each click is acknowledged immediately.
- Show draft pull requests with a distinct draft status instead of displaying them as open.
- Hide the conversation outline when there is not enough room to expand its labels, so it no longer clips against the window edge.
- Hide the unsupported Off option in the /model thinking switcher for always-on models that already expose multiple effort levels.

### Polish

- Refresh the web UI with a new design system, including updated colors, typography, spacing, light and dark palettes, restyled tooltips, and subtle enter/exit and expand/collapse animations.
- Group consecutive tool calls into a collapsible stack with per-tool renderers, including diff line-count chips for edits and inline previews for image, video, and audio results.
- Improve session search with a Cmd/Ctrl+K palette that filters by title, workspace, and last prompt with highlighted matches. Press Cmd+K or Ctrl+K to open it.
- Show queued prompts inline below the running turn in the web chat, and split Stop into its own button so Send no longer interrupts.
- Show the conversation outline as one entry per user query that expands into a labeled list on hover.
- Replace the Explore and Native theme options with a single chat layout and a Blue or Black accent-color setting.
- Add workspace sorting by manual order or last-edited time, plus collapse-all and expand-all controls, to the sidebar.
- Show time, duration, connection, and stack details in web error and warning toasts.
- Use one consistent modal dialog for confirmations in the web UI (archive session, delete workspace, delete provider, undo message, and mode toggles).
- Reduce the default TUI transcript window to keep long sessions responsive.
- Reduce the web composer's default height for a more compact empty state, and fix ArrowUp recalling the previous message while editing a multi-line draft; ArrowUp now recalls only from the very start of the text and is disabled in the expanded editor.
- Remove the fade-out animation when undoing a message in the web chat.

## 0.21.1 (2026-07-01)

### Bug Fixes

- Keep the waiting spinner visible while encrypted reasoning streams, fixing a blank spinner-less gap before the first response text appears.

## 0.21.0 (2026-07-01)

### Features

- Plugins can now provide slash commands via a `commands` field in their manifest, registered as `<plugin>:<command>` and invoked with `$ARGUMENTS` expansion.
- Add Mermaid diagram rendering to the web chat. Fenced `mermaid` blocks in assistant responses now render as diagrams. KaTeX math and Mermaid diagram parsing also run in Web Workers to keep the UI responsive during live streaming.

### Bug Fixes

- Stop a malformed message history from permanently bricking a session on strict providers (Anthropic). The request is repaired before sending — orphaned tool calls are closed and empty/whitespace-only text blocks dropped — and if the provider still rejects its structure, it is resent once with a wire-compliant rebuild.
- Force-exit headless runs (`kimi -p`) so a stray ref'd handle left over from the run can't keep a completed run alive until an external timeout, and bound prompt cleanup so a wedged shutdown step can't hang shutdown.
- Fix @ file mentions not opening when typed inside a slash command argument.
- Fix adding a workspace by path in the web UI failing silently when the daemon rejects the path; it now shows an error instead of a broken workspace.
- Fix duplicate workspaces showing in the web sidebar when the same folder is registered more than once.
- Fix the web workspace rename not persisting after a page refresh.

### Polish

- Add a double-Esc shortcut to open the undo selector. Press Esc twice while idle to undo.
- Show file path completions when typing `/` in shell mode (`!`).
- Always show the usage-data opt-out toggle in the web settings with a clearer label and description.

### Refactors

- Rework conversation compaction:
  - Keep only recent user prompts plus a single user-role summary; drop assistant and tool messages.
  - Repair tool_use/tool_result adjacency before sending, fixing a strict-provider HTTP 400 when a tool call and its result became non-adjacent.
  - Merge consecutive user turns for strict providers (Gemini/Vertex), fixing an HTTP 400 ("roles must alternate") after compaction or when a turn is steered in right after a tool result.
  - Micro-compaction now defaults off.
- Refactor the thinking effort system
- Add a server-side key-value store API for persisting web UI preferences to the user's data directory.

## 0.20.3 (2026-06-30)

### Bug Fixes

- Fix provider error messages rendering as blank lines in the TUI when the server returns an HTML error page.
- Fix the web composer being hidden behind the mobile Safari toolbar and the page auto-zooming when the composer is focused.

### Polish

- Refresh provider model lists automatically in the background instead of only at startup, so newly available models appear without restarting.
- Glob now uses ripgrep, so it respects .gitignore by default, supports brace patterns, returns only files, and keeps partial results with a warning when some directories are unreadable.

### Refactors

- Align malformed tool call argument handling with schema validation fallback.

## 0.20.2 (2026-06-29)

### Features

- Support the Anthropic-compatible protocol for Kimi Code, including video input.
- Add a completion sound and question notifications to the web UI, with separate Settings toggles for completion notifications, question notifications, and sound. Question notifications default off so question text only reaches your desktop after you opt in.
- Add `KIMI_CODE_CUSTOM_HEADERS` for custom outbound LLM request headers, and send the `User-Agent` header to non-Kimi providers. Set `KIMI_CODE_CUSTOM_HEADERS` to newline-separated `Name: Value` lines.
- Add an optional `exclude_empty` parameter to the session list API to omit sessions that have no messages.

### Bug Fixes

- Recover from provider 413 context overflows by compacting before retrying.
- Cap compaction output at 128k tokens by default to avoid provider `max_tokens` errors.
- Fix compaction ignoring the configured max output size.
- Fix unnecessary full-screen redraws when typing in the input box or toggling the slash panel.
- Keep unsent composer attachments scoped to their session in the web UI, so switching sessions no longer leaks them into another session's next message.
- Fix the web composer occasionally keeping typed text after sending the first message of a new session.
- Fix debug timing output lingering after undoing a turn.
- Fix working tips getting squeezed against the agent swarm progress bar.

### Polish

- Rework the web ask-user-question card into a step-by-step wizard so multi-question navigation and the final Submit action are easier to see.
- In the bundled web UI, a new session is now created only when the first message is sent, so `+ New` without a workspace opens the composer instead of making an empty session.
- Restore each session's scroll position when switching back to it in the web UI.
- Keep the open side panel when switching between sessions in the web UI.
- Scope the web composer's up/down input history to the current session instead of sharing it across all sessions.
- In the bundled web UI, `/new` and `/clear` are now aliases that open the session onboarding composer and focus the input. iOS auto-zoom is prevented by keeping text inputs at 16px instead of disabling viewport scaling.
- Hide unused "New Session" entries from the web session list by default.
- Remove the `/sessions` slash command from the web UI; the sidebar already covers session browsing.
- Show the first five sessions per workspace in the web sidebar instead of ten.
- Replace the web composer attach button's plus icon with an image icon.

### Refactors

- Route Kimi Code models on the Anthropic-compatible protocol through the beta Messages API.
- Upgrade web markdown renderer dependencies (katex, markstream-vue, shiki) for bug fixes and performance improvements.
- Add provider type and protocol attributes to turn and API error telemetry.

## 0.20.1 (2026-06-26)

### Features

- Plugins now support declaring lifecycle hooks in `kimi.plugin.json` to run scripts at specific stages. See [Hooks in Plugins](../customization/plugins.md#hooks-in-plugins).
- `/feedback` now supports attaching diagnostic logs and codebase context.
- Add the `kimi update` command, equivalent to `kimi upgrade`, for upgrading to the latest version.
- `kimi web` adds the `--allowed-host <host>` option to add a specified Host to the DNS-rebinding allowlist; 403 errors now explain how to allow it via `--allowed-host` or `KIMI_CODE_ALLOWED_HOSTS`, e.g. `kimi web --allowed-host example.com`.

### Bug Fixes

- Fix kimi server failing to start on Windows after the first run.
- Fix the Web UI opened by the `/web` command not signing in automatically; the terminal now prints the access token.
- Cap chat-completions providers' `max_tokens` to the remaining context window, avoiding context overflow and invalid parameter errors.

### Polish

- Optimize the default system prompt and built-in tool descriptions to stop the agent from blocking background tasks, unify tool guidance across profiles, and surface previously missing tool-result details (fetched-page mode, Grep match totals).
- Cache rendered message lines to keep the terminal responsive in long conversations.
- Retain only recent turns in the transcript and collapse older steps within each turn to keep long sessions responsive.
- Make the web chat input grow with its content and add an expandable editor for longer messages.
- Show the done / in progress / pending breakdown of hidden todos in the collapsed todo panel.

## 0.20.0 (2026-06-26)

### Features

- Add shell mode to the TUI. Type `!` in the input box to enable it. For long-running commands, press Ctrl+B to move them to the background. For example, you can run `!gh auth login` to sign in to the GitHub CLI without opening a new terminal.
- Add a `--host` CLI option so `kimi web --host` can expose the server to the internet, with hardened token authentication, rate limiting, and other security measures.
- Render LaTeX display math (`$$…$$`) in the web UI.

### Bug Fixes

- Fix a startup crash on Linux caused by an unhandled native clipboard error.
- Fix `kimi web` and `/web` failing to start the background server daemon on Windows with `spawn EFTYPE` when the CLI is installed via npm/pnpm or run from source. The official single-binary install script was not affected.
- Fix the terminal window repeatedly losing focus on Linux Wayland, which broke IME input.
- Stop auto-dismissing questions in the web UI after 60 seconds so they wait for the user's answer.
- Fix explore subagents silently losing git context when git commands time out or the directory is not a repository.
- Fix Ctrl-C during compaction so it clears a pending editor draft first instead of cancelling immediately.
- Fix MCP server working directories when sessions are hosted by the web server.
- Fix duplicate session snapshot reloads in the bundled web UI during resync.
- Fix truncated skill descriptions missing an ellipsis in the model's skill listing.

### Polish

- Redesign `/plugins` as a single tabbed panel: **Installed** (manage installed plugins — toggle, remove, MCP, details, reload), **Official** (Kimi-maintained marketplace plugins), **Third-party** (marketplace plugins from other publishers), and **Custom** (install straight from a GitHub URL, zip URL, or local path). Use `Tab` / `Shift-Tab` to switch tabs.
- Show a line-by-line diff when the agent edits or writes a file in the web chat.
- Show the plan body and approach choices in the plan review card when exiting plan mode in the web UI.
- Show the full accumulated progress of a subagent in its detail panel, with concise tool-call summaries instead of raw JSON.
- `/reload` now refreshes the assistant's view of plugin skills, so plugin changes take effect in the current session instead of requiring a new one.
- Replace silent AGENTS.md truncation with a visible warning in the TUI status bar and web UI.
- Add a confirmation prompt before installing third-party plugins.
- Show update badges on the `/plugins` Installed tab, where Enter now installs the available update and I opens plugin details.
- Add a copy button to user messages in the web chat.
- Preserve full tool output logs when previews are truncated and link background task completion notifications to saved output.
- Sync session title changes across all connected clients in server mode.
- Add Ctrl+U and Ctrl+D as page up and page down shortcuts in the task output viewer.
- Add a hint to the per-turn step limit error pointing users to the `loop_control.max_steps_per_turn` config option.
- Reduce streaming redraw cost for long assistant messages with code blocks.
- Page the web session list per workspace so the first screen no longer fetches every session up front.
- Keep the web session sidebar from re-rendering on every streaming token to improve rendering performance.
- Create missing parent directories automatically when writing a file.
- Improve the image paste hint.

## 0.19.2 (2026-06-24)

### Features

- Keep drag-and-drop workspace reordering in the web sidebar, with sort order persisted locally; sessions now also float to the top of their group as soon as a new message arrives.
- Add an Alt+S shortcut in the model picker to switch the model for the current session only, without saving it as the default.
- Add a Ctrl+T shortcut to expand and collapse a truncated todo list.
- Add `-c` as a shorthand for `--continue`.

### Bug Fixes

- Fix yolo mode in the web app auto-approving plan reviews and sensitive file access.
- Fix resume not realigning a tool call that was interrupted mid-history.
- Fix the composer's ↑/↓ input-history recall doing nothing right after the first message of a new session.
- Fix stale rows occasionally leaving duplicate input boxes after tall content shrinks.
- Fix inline images being rendered as broken escape sequences in the transcript.
- Fix code blocks nested inside list items rendering blank in the web chat after a turn finishes generating.
- Fix the Tab key unexpectedly opening the file completion list.
- Fix clipboard copy actions in the web UI when served over plain HTTP.
- Fix the web question prompt missing the free-text Other option.
- Fix web chat stop actions so stale prompt ids fall back to cancelling the active session.

### Polish

- Read large text files in bounded memory and read tail lines without scanning whole files.
- Show the command in running Bash tool cards and allow expanding it with Ctrl+O before the result arrives.
- Allow the web sidebar and detail panel to be resized up to the available viewport width, keeping their resize handles reachable on narrow windows.
- Show subcommand suggestions after Tab-completing a slash command name.
- Show a transient footer hint when an image is detected in the clipboard, displaying the platform-appropriate paste shortcut.
- Persist the collapsed state of workspace groups in the web sidebar across page reloads.
- Add a development-mode indicator to the web sidebar for local development.
- Optimize the loading tips display.

### Refactors

- Reorganize the web app's components into area subdirectories (chat/settings/dialogs/mobile) and refresh the component path comments.
- Extract several composer pieces into reusable composables.
- Extract pure turn-rendering helpers out of the chat pane into their own module.
- Extract the beta conversation outline (table of contents) into its own component.
- Extract the workspace group rendering out of the sidebar into its own component.

## 0.19.1 (2026-06-23)

### Bug Fixes

- Fix ACP editors such as Zed failing to start a new thread.
- Fix the web sidebar's unread dots getting out of sync across browser tabs.
- Clear all per-session state when a session is archived or removed, so archived sessions no longer leave orphaned data behind.

### Refactors

- Consolidate web client localStorage access and split the root state store and app shell into focused composables.

## 0.19.0 (2026-06-22)

### Features

- Added the ability to add extra workspace directories:
  - Use the `/add-dir <path>` command to add extra working directories to the current session, or remember them for the project.
  - Use `kimi --add-dir <path>` to add them on startup.
  - Project-level local config is now managed in `.kimi-code/local.toml`; we recommend adding it to your `.gitignore`.
- Allow long-running foreground commands and subagents to be moved into background tasks with `Ctrl+B`, and inspect them via the `/tasks` panel.

### Bug Fixes

- Surface provider safety-policy blocks instead of silently treating them as completed turns, and prevent the context token count from dropping to zero after a filtered response.
- Fix provider requests failing when restored conversation history contains empty text content blocks.
- Detect the real image format from file contents when reading media, so a mismatched filename extension no longer produces a data URL the model API rejects.
- Fix commands flashing an empty console window on Windows.
- Stop showing unread dots on cancelled or failed sessions in the web sidebar.

### Polish

- Speed up session snapshot loading with a direct disk reader and a request timeout safeguard, keeping the previous path as a legacy fallback.
- Show longer branch names in the web chat header and expose the full name on hover.
- Keep the web page title fixed instead of changing with the session or workspace name.
- Polish file mention UX.

### Refactors

- Unify image format detection when sniffing fails.
- Consolidate web client localStorage access and decouple appearance/notification state into dedicated modules.

## 0.18.0 (2026-06-18)

### Features

- Add session filtering to the web sidebar, filtering by title and the last user prompt.
- Add scroll-up lazy loading for older messages in the web chat session view.
- Add an environment variable to cap AgentSwarm concurrency during the initial ramp, so large swarms do not trip provider rate limits as easily.

### Bug Fixes

- Fix the web app only loading the 20 most recent sessions.
- Fix web slash skill selection sending immediately and allow slash search to match skill names by substring.
- Fix the highlighted web slash command not staying visible while navigating a long slash menu.
- Fix incorrect display after archiving the last session.
- Fix the web login slash command description to match the browser authorization flow.

### Polish

- Redesign the web OAuth login dialog so the order of steps is unambiguous.
- Show the current version in web settings.
- Allow long web slash command names and descriptions to wrap without overflowing the slash menu.
- Add `/reload` suggestion in plugin-change hints.

## 0.17.1 (2026-06-17)

### Bug Fixes

- Fix the `kimi web` command failing to start in the background.
- Stop the background local server from locking the directory it was started in.
- Prevent the web login dialog from closing when clicking the backdrop.

### Polish

- Group the default model dropdown in web settings by provider.

## 0.17.0 (2026-06-17)

### Features

- Add Kimi Code Web mode, which you can start with `kimi web` or `/web` in the CLI, and continue sessions in a browser chat interface.

### Bug Fixes

- Show the underlying connection error when OAuth token refresh fails after internal retries, instead of prompting for login. Token refresh failures are no longer re-retried at the agent loop level.
- Restore the turn counter from persisted loop events on resume so post-resume turns no longer reuse turn ids that already appear in history.

### Polish

- Skip debug TPS when the output stream is too short to measure reliably.

## 0.16.0 (2026-06-16)

### Features

- Add a built-in `kimi vis` command that launches the session visualizer in your browser, pointed at your local sessions. Supports `--port`/`--host`, `--no-open`, and `kimi vis <sessionId>` deep-links.

### Bug Fixes

- Stop Anthropic-compatible providers from reading ambient Anthropic shell credentials and custom headers.
- Fix repeated compaction handling when context remains over the blocking threshold.
- Prevent session shutdown from resuming the agent when stopping background tasks.
- Project session replay ranges over rendered replay records instead of raw persisted records.
- Close wrapped output streams when buffered readers are destroyed.

### Polish

- Reduce the maximum height of the `/btw` side panel from half to one-third of the terminal.
- Polish queue pane styling.
- Add configurable banner display frequencies with local display state.

### Refactors

- Remove redundant LLM request logging context plumbing.

## 0.15.0 (2026-06-15)

### Features

- Add an all-sessions picker view with name search, paginated browsing, and clipboard-ready resume commands for sessions in other working directories.
- Add support for legacy SSE MCP servers alongside stdio and streamable HTTP transports.

### Bug Fixes

- Recover resumed sessions when an interrupted tool call result was not recorded.
- Stop writing resume version markers into persisted agent metadata.
- Do not carry obsolete legacy loop, background, plan, yolo, or unknown experimental flags into migrated config files.
- Repair mismatched JSON Schema types emitted by Xcode 26.5 MCP server for Moonshot compatibility.

### Polish

- Keep TUI components within narrow terminal widths by wrapping, compacting, or truncating lines that could exceed the render width.
- Prompt the CLI to show one brief same-language status sentence before non-trivial tool calls.
- Extend the same-language rule to the model's reasoning, so thinking follows the user's language while keeping code and technical terms in their original form.
- Read media files using header-detected types before falling back to media extensions.
- Prioritize clearing draft editor text before Ctrl-C cancels an active stream.
- Collapse hidden directories in the workspace prompt and explain how to inspect them.
- Include the skill's directory on the loaded-skill context block so the agent can locate a skill's bundled resources (scripts, templates) after it is invoked.
- Show the all-sessions toggle hint when the current working directory has no sessions.
- Clarify that compaction summaries must be emitted in the final answer.
- Clarify AGENTS.md prompt guidance and mark truncated instruction files.

### Refactors

- Resolve model capabilities through a static lookup instead of instantiating a temporary provider.
- Decouple agent skill access from session-specific registry implementations.
- Optimize the npm packaging system.

## 0.14.3 (2026-06-14)

### Polish

- Refresh provider model metadata before opening the model picker.

## 0.14.2 (2026-06-12)

### Bug Fixes

- Fix endless desktop notifications in iTerm2 by only sending terminal progress sequences to terminals that support them.
- Show completed and cancelled compaction records correctly when resuming a session.
- Drop invalid config.toml sections with a warning instead of failing to start.

### Polish

- Stream foreground Bash stdout and stderr while commands are still running.
- Allow `--auto`, `--yolo`, and `--plan` to be combined with `--session` or `--continue` by applying the requested mode to the resumed session.
- Qualify sub-skill names with their parent prefix and expose sub-skills as dotted slash commands in the TUI.
- Sync custom registry provider additions, removals, and rotated registry keys during startup refresh.

## 0.14.1 (2026-06-12)

### Bug Fixes

- Cancel active turns during session shutdown so foreground shell commands do not outlive prompt-mode exits.
- Stop background tasks by default when sessions close.
- Prevent overlapping interactive agent requests from using the wrong active agent.
- Fix premature stream close errors when shell processes time out or are killed.
- Degrade unsupported audio/video to placeholder text and reattach tool result media instead of silently dropping them.
- Send OpenAI Responses system prompts as request instructions.
- Propagate configured execution environment overrides across spawned processes.
- Fix ACP file reads and edits for Windows workspaces opened through IDE clients.
- Require AgentSwarm tool calls to run alone in a model response.

### Polish

- Add runtime support for dynamic MCP server updates, reference skills, replay timestamps, and Node file uploads.
- Add a YOLO choice when starting swarm tasks from Manual mode.
- Polish builtin skills.
- Find slash commands by their aliases in autocomplete — typing `/clear` now suggests `new (clear)`.
- Wrap long command and skill descriptions in the autocomplete menu onto a second line instead of cutting them off.
- Display a tips banner below the welcome panel on startup.

## 0.14.0 (2026-06-10)

### Features

- Add an `Interrupt` hook event that fires when the user interrupts a turn (e.g. pressing Esc), letting hooks observe the turn stopping instead of getting stuck on a working state.

### Bug Fixes

- Preserve image outputs from tools when using OpenAI-compatible chat completions.

## 0.13.1 (2026-06-10)

### Bug Fixes

- Prevent forking sessions during active turns and consolidate wire protocol definitions into a shared internal package.
- Fix Kimi Datasource to use the matching OAuth credentials and service endpoint for the active Kimi Code environment.
- Fix goal marker text overflowing terminal width.

### Polish

- Add Claude Fable 5 support to the Anthropic provider.
- Add an interactive undo selector and clearer undo-limit messages.
- YOLO mode no longer asks before writing or editing files outside the working directory.
- Clarify active skill prompts so loaded skills are no longer represented as system reminders.
- Tighten file tool guidance to route incremental edits through Edit.

## 0.13.0 (2026-06-10)

### Features

- Add custom color themes. Define your own palette as a JSON file in `~/.kimi-code/themes/`, or generate one with the built-in `/custom-theme` skill command.
- Add `/import-from-cc-codex` to import selected Claude Code and Codex instructions, Skills, and MCP settings.
- Show available plugin updates in the marketplace.

### Bug Fixes

- Fix Windows builds and development launches that could fail when package binaries resolve to command shims.
- Fix device login to keep the URL and code visible when the browser cannot be opened.

### Polish

- Clarify grouped subagent progress with active status breakdowns and elapsed time.
- Truncate queued message display to a single line with ellipsis when it exceeds terminal width.

## 0.12.1 (2026-06-09)

### Bug Fixes

- Allow obsolete experimental config entries to remain without blocking startup.
- Pass through xhigh reasoning effort for OpenAI-compatible chat completions requests.

## 0.12.0 (2026-06-09)

### Features

- Add the `/swarm` command for running agent swarms with live progress and rate-limit-aware retries.
- Make goals, background questions, and sub-skill discovery available without experimental opt-ins.
- Honor the standard `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` / `NO_PROXY` environment variables, including SOCKS proxies, for all outbound traffic.
- Support Homebrew installations.
- Enable micro compaction by default. Disable via `/experiments`.

### Bug Fixes

- Fix ACP slash skill routing, bootstrap context reads, file and permission edge cases, subagent event handling, and stale-file edit messaging.
- Fix goal resume behavior by restoring goal state from agent records.
- Fix thinking text and tool output display for subagents.
- Fix session workdir mismatch on Windows caused by inconsistent path separators.
- Fix the `/mcp` status panel border being broken by multi-line MCP server errors, which are now folded onto a single row.
- Detect Git Bash installed through Scoop and other Git shims on Windows.
- Show the underlying error when migration fails.
- Allow the startup session picker to exit with repeated Ctrl-C or Ctrl-D.

### Polish

- Remove the per-turn auto-compaction limit so long conversations can keep compacting instead of failing early.
- Improve goal mode outcome handling with follow-up messages, safer error pauses, and clearer TUI transcript display.
- Show full plan cards directly and remove the Plan card keyboard shortcut.
- Wrap long single-line shell commands in approval prompts so the full command remains visible.
- Rework file reference completion in the TUI.
- Load Kimi-specific user Skills and global agent instructions from `KIMI_CODE_HOME` when it is set.

## 0.11.0 (2026-06-05)

### Features

- Add experimental sub-skill discovery gated by the `KIMI_CODE_EXPERIMENTAL_SUB_SKILL` environment variable. Ships the `sub-skill` builtin bundle (`sub-skill.review`, `sub-skill.consolidate`) for inventorying and consolidating skills into hierarchical groups.
- Add the following environment variables:

  - `KIMI_MODEL_TEMPERATURE`, `KIMI_MODEL_TOP_P` — sampling parameters applied globally to any `kimi` provider (not tied to `KIMI_MODEL_NAME`).
  - `KIMI_MODEL_THINKING_KEEP` — Moonshot preserved-thinking passthrough (`thinking.keep`), injected only while Thinking is on.
  - `KIMI_CODE_NO_AUTO_UPDATE` (legacy alias `KIMI_CLI_NO_AUTO_UPDATE`) — fully disables the update preflight (no check, background install, or prompt).
- Show built-in skills as direct slash commands and group them ahead of external skill commands.

### Bug Fixes

- Fix slash command autocomplete so goal text can be submitted when the cursor is before existing text.
- Fix queued goals so failed promotion attempts do not lose or duplicate queued work.
- Fix upcoming-goal queue handling while editing or pasting queued goals.
- Ask before starting goals in YOLO mode so users can switch to Auto for unattended work.
- Show concise provider filtering errors when responses are blocked before visible output.
- Show "unknown command" instead of "too many arguments" when an invalid subcommand is entered.
- Clamp OpenAI Chat Completions `xhigh` and `max` thinking effort to `high` unless the model supports `xhigh` on `v1/chat/completions`.
- Preserve thinking effort when compacting long conversations.
- Refresh provider model metadata when capabilities change without model ID changes.

### Polish

- Show the upcoming-goal confirmation with the same accent treatment as goal lifecycle messages.
- Start upcoming goals immediately when there is no active goal to wait for.
  Support multiline edits when managing upcoming goals.
- Use a fixed 30-minute timeout for subagents and show concise resume instructions when they time out.
- Highlight goal queue subcommands while typing slash commands.

## 0.10.1 (2026-06-05)

### Bug Fixes

- Fix a crash when starting a goal in the TUI.

## 0.10.0 (2026-06-04)

### Features

- Users now can prepare several goals for the agent to work on sequentially. The agent will pick up the next goal from the queue once the current goal is completed. Use `/goal next <objective>` to queue a goal and `/goal next manage` to review and change the queue interactively.
- Add the built-in `update-config` skill — you can now have Kimi edit its own config files.
- Add persistent experimental feature toggles and a TUI panel that applies confirmed changes by reloading the current session.
- Add `/reload` to reload the current session and apply updated config files, plus `/reload-tui` to reload only TUI preferences.
- Add a doctor command for validating Kimi Code configuration files.

### Bug Fixes

- Normalize malformed Responses stream rate limit errors as provider rate limit failures.
- Keep managed OAuth credentials scoped to their configured authentication and API endpoints.
- Stop carrying active and queued goals into forked sessions.
- Fail early when Git Bash is missing on Windows before starting CLI sessions.
- Refresh the update target before showing foreground update prompts so the displayed version matches the install.
- Point session error diagnostics to the `/export-debug-zip` command.
- Set terminal tab titles without renaming the running process.

### Polish

- Start automatic background updates as soon as startup's fresh update check finds a newer version.
- Set the CLI process title to kimi-code during startup.
- Lowercase the stale file content message in edit tool errors.

### Refactors

- Ensure Nix-packaged CLI builds can find ripgrep and fd.

### Other

- Document the Git Bash prerequisite for Windows installs.

## 0.9.0 (2026-06-03)

### Features

- Add the `kimi acp` subcommand: kimi-code now speaks [Agent Client Protocol 0.23](https://agentclientprotocol.com/) over stdio so IDEs (Zed, JetBrains AI Chat, custom clients) can drive sessions directly — coverage matrix, Zed configuration and breaking pre-release notes are in [kimi acp Subcommand Page](https://moonshotai.github.io/kimi-code/en/reference/kimi-acp.html).
- Add `/btw` for side-channel conversations without steering the active main turn, and allow `/btw` to open the side-channel panel before entering a question.

### Bug Fixes

- Fix external editor (Ctrl+G) on Windows by removing `/bin/sh` dependency and using platform-aware shell quoting for temp file paths.
- Use the OpenAI completion token field required by newer Chat Completions models.
- Use configured model output limits for completion token caps.
- Fix goal budget tool schemas for OpenAI-compatible providers.
- Resume saved subagents lazily when they are accessed.

### Polish

- Unify the interaction and visuals across TUI dialogs and selectors.
- Log enabled experimental flags at startup.

### Refactors

- Allow SDK runtime creation to use a separate RPC client while preserving local CLI startup.

## 0.8.0 (2026-06-02)

### Features

- Add experimental goal mode for longer tasks that need more than one turn. Turn it on with `KIMI_CODE_EXPERIMENTAL_GOAL_COMMAND=1` before you start Kimi.

  Use `/goal <objective>` in the TUI when you want Kimi to keep working on one task across turns. For example:

  ```text
  /goal Fix the failing checkout test
  ```

  Kimi shows the goal in the TUI and keeps progress visible while it works. Use `/goal status`, `/goal pause`, `/goal resume`, `/goal cancel`, and `/goal replace <objective>` to manage the goal. This feature is still experimental. Try it and tell us what would make it more useful.
- Add `kimi provider` CLI subcommand with `add`, `remove`, `list`, and `catalog list` / `catalog add` actions, so providers from a custom registry (api.json) or the public models.dev catalog can be imported and managed without launching the TUI.
- Add background structured questions so agents can continue while waiting for user answers.
- Add background automatic upgrades, which can be disabled in tui.toml.
- Add `/undo` slash command to withdraw the last prompt from conversation history, and keep replay records in sync when a prompt is undone.
- Add a `kimi upgrade` command for manually checking and upgrade Kimi Code CLI.
- Add approval lifecycle hook events for observing pending and completed permission prompts.
- Allow subagents to use custom tools registered on their parent agent.
- Allow glob searches to target explicit absolute paths outside the workspace.

### Bug Fixes

- Fix cross-provider replay failures from incompatible tool call IDs and unsigned Claude thinking history.
- Fix custom registry provider handling during re-import. Prevent loss of multi-provider entries and remove stale providers along with their model aliases and default model references.
- Fix tool output preview rendering: trim trailing empty lines, append ellipsis to multi-line Bash command headers, and truncate long single-line output by visual wrapped lines instead of raw newline count.
- Fix slash-activated skills not being recognized by the model due to missing system reminder wrapper.
- Fix a crash in the `/sessions` picker on very narrow terminals by clamping every rendered line to the terminal width.
- Normalize glob patterns before brace expansion to prevent incorrect path matching.
- Prevent modified keyboard release sequences from appearing after exiting the CLI.
- Fix Git Bash path detection on Windows by also searching `usr\bin\bash.exe` locations, which is where bash lives in many Git for Windows installations where `bin\bash.exe` does not exist.

### Polish

- Show MCP server summary in the welcome panel and add configuration hints in the /mcp command output.
- Point users to `/provider` instead of the removed `/connect` command in the welcome screen and the no-models-configured hint.
- Append the current todo list as markdown to compaction summaries before writing them to history.
- Show the full model name in the footer status bar instead of truncating the provider prefix.
- Remind the model to refresh TodoList during long-running tasks and strengthen TodoList progress-tracking guidance.
- Replace chalk named color with theme-aware hex in session-directory warning.

### Refactors

- Consolidate background task management under the agent background runtime.

## 0.7.0 (2026-06-02)

### Features

- Add `/provider` command for managing AI providers, support custom registry imports, and introduce a tabbed model selector. It replaces the deprecated `/connect` command — use `/provider` instead.
- Render scheduled reminders distinctly in the TUI, expose cron fired events to SDK clients, and report cron fire times with local timezone offsets.
- Add `KIMI_MODEL_ADAPTIVE_THINKING` (and a matching `adaptive_thinking` model-alias field) to force adaptive thinking (`thinking: { type: 'adaptive' }`) on or off, overriding the Anthropic model-name version inference. This lets custom-named compatible endpoints that back an adaptive-capable model opt in even when the model name does not encode a parseable Claude version.

### Bug Fixes

- Report truncated compaction summaries clearly and apply valid completion token budgets across supported providers.
- Fix glob pattern backslash escaping and include match count in truncation messages.

### Polish

- Clarify Kimi Platform API key login labels and prompt details.
- Polish a small TUI visual interaction.

## 0.6.0 (2026-05-29)

### Features

- Add a `KIMI_MODEL_*` environment-variable channel that lets you run Kimi Code against a specific model (provider type, base URL, API key, context size, capabilities, and thinking settings) without editing `config.toml`.
- Install plugins directly from GitHub repository URLs, and surface each install's origin and trust level (kimi-official, curated, third-party) in the plugin manager.

### Bug Fixes

- Show the real terminal status of background agents in the transcript so lost, failed, and killed ones no longer appear as completed, and include the resume agent id and recovery instructions in the failure notification so the model can resume reliably.
- Recover from provider model token limit errors during long conversations.
- Automatically retry when a model response stream is dropped mid-flight (a `terminated` error) instead of failing the turn.
- Handle context overflow errors consistently across provider responses.
- Back off failed compaction retries by a fixed slice of the model context window.
- Fix the native self-updater reporting a successful update when the install command actually failed.
- Project persisted hook and blocked prompt messages into model context.
- Keep blocked prompt hook conversations available to subsequent model turns.
- Fix footer leaking onto the terminal when resuming a non-existent session.
- Fix automatic ripgrep installation when temporary files are on another filesystem.

### Polish

- Remove the default per-turn step limit of 1000. Users can still set `max_steps_per_turn` in config to enforce a custom limit.
- Support querying sessions by sessionId or workDir in listSessions, and show a helpful cd command when resuming a session from a different working directory.
- Expand the footer's rotating tips to surface more commands and shortcuts, featuring newer and important ones more prominently.
- Improve the usage information display in the TUI.
- Restrict plugin trust badges to Kimi-hosted plugin CDN URL patterns.
- Clarify subagent and background task stop messages as user-initiated.
- Align the datasource plugin with the generic two-tool workflow.

### Refactors

- Introduce `ModelProvider` interface and `SingleModelProvider` to decouple `Agent` from `ProviderManager`.
- Split `RuntimeConfig` into `Kaos` and `ToolServices` and update all references accordingly.
- Slim the LLM diagnostic logs with fewer, more compact fields.
- Relocate shared tool service typing to the tool support layer.

## 0.5.0 (2026-05-28)

### Features

- Add scheduled tasks:

  You can now ask the agent to remind you at a specific time, run a task on a recurring cron schedule (for example, check a deploy every 5 minutes or run a daily report every weekday at 9am), or come back on its own in a few minutes to continue what it was doing.

  Schedules use the standard 5-field cron syntax.

- Add `/auto` slash command and `--auto` CLI flag for auto permission mode.
- Show file content and diff in Write and Edit approval prompts, and open them in a dedicated full-screen viewer on ctrl+e instead of expanding inline.

### Bug Fixes

- Fix compaction to handle edge cases where no messages are compactable and improve retry logic.
- Fix official datasource tools to preserve complete responses and write returned result files.
- Fix migration mapping the legacy `default_yolo` key to the dead `yolo` field instead of `default_permission_mode`.

### Polish

- Add a clickable changelog link to the update prompt.
- Show the full Bash command when expanding a Bash tool card with `ctrl+o`. The header still truncates long commands at 60 chars, but the expanded view now reveals the complete multi-line command above the output.
- Shorten the session title written to the terminal window/tab from 80 to 32 characters so long first messages and pasted content no longer stretch the tab bar past readable width.
- Cap the inline todo panel at five rows and show a `+N more` indicator so long task lists no longer fill the screen.
- Clarify plugin manager keyboard shortcuts and show plugin state changes inline.
- Report discovered plugin skills in plugin manager summaries.
- Offload large base64 media payloads from `wire.jsonl` into external blob files to reduce wire size and memory pressure during session replay. Includes an in-memory read-through cache on `BlobStore` so repeated rehydration avoids redundant disk reads.
- Wrap long question, body, and option text in the AskUserQuestion dialog instead of truncating with an ellipsis. The question prompt, body description, option label, option description, and submit-tab review entries now flow onto multiple lines with a hanging indent.

### Refactors

- Refactor TUI code structure.

## 0.4.0 (2026-05-27)

### Features

- Add user-global plugin installation, interactive plugin management, plugin-provided skills, and plugin-owned MCP servers.
- Expand folded paste markers on second paste.
- Rework tool permissions: reads outside cwd no longer prompt, session approvals match the exact call, and path-based rules are case-insensitive.
- Add `/export-debug-zip` slash command to export the current session as a debug ZIP archive directly from the TUI.
- Add `/export-md` slash command to export the current session as a Markdown file.

### Bug Fixes

- Prevent the TUI from crashing when pull request lookup fails during startup.
- Fix thinking spinner leaking past turn end when an empty thinking delta creates an orphaned thinking component.
- Show the original session resume command after forking a session.
- Restrict plugin zip installs to manifests at the archive root or a single wrapper directory.
- Route session-tagged log entries exclusively to the session sink instead of duplicating them to the global sink. Consistently omit stable main-agent context keys from all session log lines that carry `agentId=main`.

### Refactors

- Refactor TUI resume replay logic.
- Use one retry classification for transient LLM failures across regular turns and compaction.

### Other

- Enhance `kimi export` to include more diagnostic information in the manifest.

## 0.3.0 (2026-05-26)

### Features

- `/logout` now opens a picker so you can choose which provider to log out of, instead of always logging out the one tied to the current model. The current provider is highlighted by default, so pressing Enter matches the previous behavior. The command is also available as `/disconnect`.
- The `openai` provider now works out of the box for OpenAI-compatible reasoner models: it auto-detects thinking fields in responses (`reasoning_content` / `reasoning_details` / `reasoning`) and auto-injects `reasoning_effort` when history contains prior thinking. DeepSeek, Qwen, One API and other gateway-fronted services no longer need a hand-set `reasoning_key`, which remains available as an explicit override for non-standard gateways.

### Bug Fixes

- Prevent running the `/model` and `/sessions` slash commands while streaming or compacting context.
- Preserve catalog-declared interleaved reasoning fields for OpenAI-compatible models configured through `/connect`.
- Fix API key input dialog showing a masked dot in empty state.
- Fix user skills in `~/.agents/` not being loaded.
- Restore real-time token display for running subagents in the TUI.
- Hide the todo panel on resume when all todos are already completed.
- Always emit a paired tool result when a tool returns a malformed or missing result, preventing the next request from failing with a missing tool_call_id error.
- Fix Plan mode session resets so new sessions no longer fail after plan review rejection and continue receiving events after setup errors.
- Exit promptly when the controlling terminal goes away. The TUI now handles `SIGHUP` / `SIGTERM` and stdout/stderr `EIO` / `EPIPE` / `ENOTCONN` errors, preventing leftover `kimi` processes that pin a CPU core after the parent shell or multiplexer dies unexpectedly.
- Avoid overly small local completion caps that can truncate reasoning before summaries are produced.

### Refactors

- Make `AgentRecords` hold the `Agent` instance directly and inline the restore dispatch logic.

### Other

- Improve the Write tool UX.

## 0.2.0 (2026-05-26)

### Features

- Add a `/connect` command that configures a provider and model from a model catalog.
- The `/connect` provider and model pickers now support type-to-search filtering, and long lists are paginated. The `/model` picker is also paginated when many models are configured.
- Add `Ctrl-J` as an additional shortcut for inserting new lines in the TUI prompt.
- Add wire record migration handling during session replay.
- Migrate user skills from `~/.kimi/skills/` to `~/.kimi-code/skills/` during the first-launch migration; existing target skills are kept.
- Emit session resume hint as a structured meta message in stream-json output format.

### Bug Fixes

- Report the macOS product version in OAuth device information instead of the Darwin kernel version.
- Correct the `X-Msh-Platform` header value to `kimi_code_cli`.
- Clarify the prompt-mode error when no model is configured by pointing users to the login flow.
- Hide the empty current session from the sessions picker while keeping other empty sessions visible.
- Stop mentioning OAuth credentials in the migration UI — they are never migrated, so the previous "needs /login" notice misread as a failure. OAuth-only installs no longer trigger the migration screen.
- Surface API-provided error messages during feedback, usage, login, and model setup failures.
- Persist model selections from the terminal UI to the default configuration, and honor the configured default thinking state for new sessions.
- Retry compaction responses that do not contain a summary before updating conversation history.
- Avoid CPU spikes from large streamed tool arguments and coalesce high-frequency streaming UI updates.
- Resume sessions with a newer wire protocol version instead of failing. A warning is now shown in the TUI and records are replayed without migration.
- Warn tmux users when extended key settings may prevent modified Enter shortcuts from working.
- Let Kimi requests use the remaining context window for completion tokens by default while keeping explicit environment limits as hard caps.

### Refactors

- Flatten tool call data by inlining tool names and arguments at the top level, and limit legacy record migration so it only rewrites matching tool call payloads.
- Move wire metadata handling into the record layer and keep persistence backends limited to storage operations.

### Other

- When no models are configured, `/model` and the welcome panel now point users to `/login` (for Kimi) and `/connect` (for other providers).
