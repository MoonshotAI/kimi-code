# Interaction and input

Kimi Code CLI runs as an interactive TUI (terminal user interface) built around three components: the input box, the conversation view, and the status bar. This page covers how to enter text, paste media, navigate the approval flow, and switch between modes.

## Input box basics

The input box accepts free-form text. Press `Enter` to send, or `Shift+Enter` / `Ctrl+J` to insert a newline. When the input box is empty, press `↑` / `↓` to browse the input history for the current working directory, including previous shell commands.

**Exiting the CLI**: press `Ctrl+D` with the input box empty, press `Ctrl+C` twice while idle, or type `/exit`. Pressing `Ctrl+C` or `Esc` during streaming output interrupts the current turn — it does not exit the program.

## Prompt prediction

After a main agent turn completes normally, Kimi Code CLI can suggest the next prompt in an empty input box. The suggestion is generated in a side request and never submitted automatically.

Prompt prediction is enabled by default in the TUI, desktop app, and web UI. Press `Tab` or `→` to insert the full suggestion, edit it if needed, and press `Enter` to submit. The suggestion hides while you type and reappears once the input is cleared, ready to be inserted again; starting a new turn or switching sessions clears it. Cancelled, failed, or blocked turns do not produce suggestions. To turn it off, set `enabled = false` under `[prompt_prediction]` in `config.toml` (see [`prompt_prediction`](../configuration/config-files.md#prompt-prediction)), or turn off **Prompt prediction** under **Settings > Agent & Sessions > Composer** in the desktop app or web UI. Over ACP (`kimi acp`) and in the VS Code extension, prompt prediction is disabled by default; set `enabled = true` under `[prompt_prediction]` to opt in.

## Pasting images and video

Kimi Code CLI supports pasting images and video directly into the input box, so you can discuss screenshots, UI mockups, architecture diagrams, or code demos without uploading or converting files first.

**Video input is a distinctive Kimi Code capability** — you can paste a video clip and have the model analyze its content, UI flow, or code walkthrough.

How to paste:

- **macOS / Linux**: `Ctrl+V`
- **Windows**: `Alt+V`

After pasting, the input box shows a placeholder that you can edit like normal text; on submit, the placeholder is replaced with the actual content. With the new fullscreen renderer (**New fullscreen renderer**, Beta) turned on in `/lab`, the placeholder is a single unit: one `Backspace` deletes all of it, and one arrow key press moves past it. A plain-text clipboard falls back to ordinary paste. Media support depends on the current model's multimodal capabilities (`image_in` / `video_in`); it is enabled by default when you are logged in to a Kimi Code account.

When a pasted image or video is saved in the session, Kimi Code sends its filename to the configured model provider. In a local execution environment, it also sends the absolute path of the saved copy so the agent can use it in a tool call. In a remote execution environment, the attachment stays on the Kimi Code host.

If a conversation accumulates more than 20 MB of media, the oldest images and videos are omitted from requests automatically.

With Kimi models, the combined duration of all videos in a single request cannot exceed 500 seconds (8 minutes 20 seconds), including videos kept from earlier messages. When the total exceeds this limit, older videos are omitted from the request automatically with a warning, while their saved local paths remain available. Trim or split a video longer than 500 seconds into shorter clips before pasting it.

## Slash commands

Type `/` to open the completion menu — it filters as you type, `Esc` closes it, and unmatched input goes to the agent as a regular message. Common commands:

| Command | Action |
| --- | --- |
| `/new` | Start a new session |
| `/sessions` | Browse and resume past sessions |
| `/compact` | Compact the current session's context |
| `/undo` | Undo recent prompts |
| `/model` | Switch the model used in the current session |
| `/plan` | Toggle Plan mode (plan first, then execute) |
| `/yolo` | Open the permission mode list with Ask When Needed preselected (routine edits and commands run automatically) |
| `/goal` | Start or manage goal mode |
| `/help` | Show all commands |

Active [Agent Skills](../customization/skills.md) are also registered as slash commands (e.g. `/skill:<name>`). For the full list, see [Slash commands reference](../reference/slash-commands.md).

## File references

Type `@` to trigger file-path completion; the selected path is inserted in relative form, and the agent loads the file content directly when it reads your message.

- **Where it works**: both git and non-git directories; hidden paths are included, `.git` is excluded
- **Ignored files**: paths excluded by `.gitignore` are included; non-ignored matches appear first at equal match quality
- **Folder suggestions**: end with `/`, so you can keep completing paths inside them
- **Fallback**: while the fast search helper is still downloading, Kimi Code falls back to a basic filesystem scan
- **Remote sessions**: when the session is bound to a [remote environment](../guides/remote-environment.md), completion candidates are served from the target's filesystem. Paths you type into a prompt also resolve on the target — the agent cannot read your local files by path, while pasted images and videos are unaffected (they travel as binary attachments)

> `@` references and slash commands are two separate mechanisms: `@` gives the agent file context, while `/` invokes built-in features or Skills.

## Approval flow

When the agent wants to run a command, change a file, or do something else with side effects, the TUI displays an approval panel for your confirmation. The [permission mode](#the-three-permission-modes) decides which operations ask.

- **Approve**: select with the arrow keys and press `Enter`, or press `1` / `2` / `3` to choose directly
- **Reject**: `Esc`, `Ctrl+C`, or `Ctrl+D`
- **Approve for this session** applies the same permission to matching calls from this agent for the rest of the session, including requests already waiting for approval.
- **Permanent rules**: add allow / deny entries in [Configuration files](../configuration/config-files.md#permission)

For Bash, the full command must match exactly. Two commands can have the same preview and still require separate approvals. **Approve once** applies only to the current request. Each new plan still needs your confirmation.

Approvals are not triggered for regular tool calls in Ask When Needed mode, for file edits inside a Git repository in Always Ask mode (except on Windows), or for writes to plan files in Plan mode.

### The three permission modes

**Always Ask mode**, formerly Manual, is the default: read-only operations and file edits inside a Git repository run automatically, while running other commands, calling MCP tools, or editing files elsewhere asks for your confirmation one by one.

::: warning File edits inside a Git repository are approved automatically
When the working directory is inside a Git repository, the agent changes files in the working directory (and in directories added with `/add-dir`) through `Write` and `Edit` without asking. Use `git status` and `git diff` to review changes in the working directory, except in files that Git ignores. It still asks when:

- you are on Windows, for any file
- the working directory is not inside a Git repository
- the file is outside the working directory
- the file is inside `.git`, such as a Git hook

To confirm every change, add `ask` rules in [Configuration files](../configuration/config-files.md#permission):

```toml
[[permission.rules]]
decision = "ask"
pattern = "Write"

[[permission.rules]]
decision = "ask"
pattern = "Edit"
```
:::

::: warning Read-only shell commands are approved automatically
Always Ask mode also runs shell commands such as `ls`, `cat`, `rg`, `find`, or `git status` without asking when they can be statically proven to be read-only. To keep confirming these commands, add an `ask` rule for them in [Configuration files](../configuration/config-files.md#permission).
:::

**Ask When Needed mode** (formerly YOLO), enabled with `/yolo`, auto-approves regular tool calls, making it suitable for batch tasks you know are safe. It still asks before sensitive actions — running dangerous commands such as `shutdown` or `rm -rf`, or exiting Plan mode — and the agent can still ask you questions. Confirmation before accessing sensitive files such as `.env` or SSH keys is off by default; enable it with `sensitive_file_guard = true` under `[permission]` in [Configuration files](../configuration/config-files.md#permission).

**Never Ask mode** (formerly Auto), enabled with `/auto`, is the fully unattended mode: every tool approval is handled automatically, including sensitive files, and the agent never asks you questions — it decides everything on its own. The one exception is Plan mode: a plan still waits for your review before the agent carries it out. The built-in dangerous-command guard asks for your confirmation before commands such as `shutdown`, `reboot`, or `rm -rf` in Always Ask and Ask When Needed mode; in Never Ask mode these commands run without interruption. With experimental **Tool approval review** (`auto_review`) enabled, Ask When Needed and Never Ask modes send `Bash` and MCP tool calls (including these dangerous commands) to a separate model for review first: when the reviewer denies a call, Ask When Needed mode asks you to confirm and Never Ask mode returns an error without running it. If the review times out, Kimi Code silently falls back to each mode's normal permission handling; if the reviewer is temporarily unavailable due to rate limits or service errors, Kimi Code shows a warning and falls back to each mode's normal permission handling; configuration or authentication errors still block the call with an error. Other built-in tools such as `Edit` and `Write` skip review and keep each mode's existing approval rules.


## Mode switching

### Plan mode

In Plan mode the agent first outputs an action plan and waits for your approval before carrying it out — useful for complex or high-risk tasks. Only you can turn Plan mode on; the agent never enters it on its own, even when you ask it to in chat.

- Toggle: `Shift+Tab` or `/plan`
- Clear the current plan: `/plan clear` (only while idle)

While planning, the main agent's `Write` and `Edit` can change only the plan file. This limit does not cover sub-agents, whose `Write` and `Edit` can change other files. The agent's shell commands and MCP tools can also change files: Plan mode does not block them or add an approval, and your permission mode decides whether they run.

| Permission mode | Shell commands and MCP tools while planning |
| --- | --- |
| Always Ask | Ask first; read-only shell commands run without asking |
| Ask When Needed | Run without asking; dangerous commands such as `rm -rf` still ask |
| Never Ask | Run without asking |

To review these calls while planning, use Always Ask mode. Calls that match an `allow` rule, or that you approved for the session, still run without asking. The [permission rules](../configuration/config-files.md#permission) in your configuration file work the same way as outside Plan mode.

After producing a plan the agent pauses for your review — you can approve it, reject it, or ask for revisions. Exiting Plan mode always requires your confirmation, in every permission mode, including Never Ask.

### Shell mode

Shell mode lets you run terminal commands without leaving the conversation. The command output is written into the conversation context, so the agent can see the results in later turns.

- Enter: type `!` in an empty input box, or paste a command that starts with `!`.
- Exit: press `Backspace` or `Esc` in an empty input box; submitting a command also returns you to normal mode automatically.
- Run in background: while a command is running, press `Ctrl+B` to move it to a background task.
- Recall previous commands: with the input box empty in shell mode, press `↑` to browse earlier shell commands; recalling one keeps you in shell mode so it runs as a command again.
- Long output: when a finished command's output is too long, the output card collapses automatically; press `Ctrl+O` to expand or collapse it together with tool output.

In shell mode the input box shows a `!` prompt on the left and the border turns violet. For example, you can run `!gh auth login` to sign in to the GitHub CLI without opening a new terminal, so Kimi can use `gh` afterward.

### Goal mode

A goal keeps the agent working toward a defined outcome across turns — a normal prompt says what to do next, a goal says what must become true. Use `/goal` for tasks with a clear finish line and verifiable evidence, like fixing a batch of failing tests or tracking down why a build fails. For one-off edits or single-answer questions, a normal prompt is usually better.

Write the objective after `/goal`, naming the finish line and the stop condition (up to 4000 characters; longer input is rejected and stays in the input box for editing):

```sh
/goal Fix every checkout-regression bug, add or update tests for each fix, then run the checkout test suite
```

Avoid broad objectives like `/goal find every bug in this codebase` — with no success criteria, the agent may block immediately or work far longer than expected. Clearly impossible goals (like `/goal prove that 1 + 1 = 3`) are marked as blocked right away.

Common management commands:

| Command | Action |
| --- | --- |
| `/goal` or `/goal status` | Show the current goal and its progress |
| `/goal pause` / `/goal resume` | Pause / resume the goal |
| `/goal cancel` | Cancel the goal (asks for confirmation; a cancelled goal cannot be resumed) |
| `/goal replace <objective>` | Replace the current goal |
| `/goal next <objective>` | Queue a follow-up goal that starts when the current one completes |

A goal stops in three ways: **complete** — achieved, cleared, and summarized; **paused** — you paused it, interrupted a turn, or an error occurred; **blocked** — the agent can't continue as stated and writes a short message explaining why. The time budget only ticks while the goal is active and the session is open — closing the session or pausing the goal stops the clock, and `/goal resume` continues with the remaining budget after you reopen the session.

In the web UI, the goal bar below the conversation lets you pause, resume, or cancel the goal directly; click it to expand details, including budget progress when a token budget is configured.

Use `/goal next <objective>` to line up follow-up work without interrupting the current goal — queued goals stay invisible to the agent until the current one completes, then the first starts automatically. `/goal next manage` opens an interactive manager to reorder, edit, or delete queued goals (arrow keys to browse, `Space` to select, `E` to edit, `D` to delete, `Esc` to cancel). Queued goals never start while the current goal is paused, cancelled, or blocked.

> Tip: in `manual` permission mode a goal may stop at tool approvals; non-interactive mode only supports creating goals (`kimi -p "/goal ..."`) — exit code `0` on complete, `3` on blocked, `6` when paused or still unfinished when the run ends.

## During streaming output

The input box remains usable while the agent is thinking or calling tools, and supports the following extra actions:

- **`Enter`**: queue the message; pick Steer under `/settings` → `Follow-up behavior` to inject it into the running turn instead
- **`Ctrl+S`**: inject the content in the input box into the running turn immediately, without waiting for it to finish
- **`Esc` / `Ctrl+C`**: interrupt the current turn
- **`Ctrl+O`**: globally toggle the collapsed/expanded state of tool output and compaction summaries

Queued messages stay in the queue through follow-up turns triggered by background-task notifications, and are sent in order only after the engine has drained all pending turns.

When the agent is waiting for background tasks through a positive-timeout `TaskOutput` call, sending a message with `Enter` steers it in and ends that wait early; messages already queued when the wait starts are steered in automatically as well. If the queue holds a shell command or a skill, automatic steering is skipped and the queue and new input stay queued until the turn ends. Press `Ctrl+S` to manually steer non-shell inputs from the editor and the queue. Background tasks keep running and existing tool results are preserved. If other foreground tools remain in the same batch, the agent processes your message after they return.

## Click to copy (Beta)

With the new fullscreen renderer (**New fullscreen renderer**, Beta) turned on in `/lab`, one click in fullscreen mode copies text you may want to paste elsewhere:

- **Working directory**: click it in the status bar to copy its full path, even when the status bar shortens it
- **Git branch**: click it in the status bar to copy the branch name
- **Retry error**: while a request is being retried, click the error under `Retrying` to copy the whole error

Each of them lights up under the pointer and darkens while you press it. After a copy, the top-right corner shows `Copied!`, or `Copied via terminal` when no system clipboard was available and your terminal copied the text instead. If the copy fails, it shows the error.

## External editor

Press `Ctrl+G` to send the current input content to an external editor. When you save and close, the text is written back into the input box; if you close without saving, the original content is preserved. This is handy when you need to enter large blocks of text or content with complex formatting.

Editor priority: `/editor` config → `$VISUAL` environment variable → `$EDITOR` environment variable. If none are set, run `/editor` first to choose a default.

## Next steps

- [Keyboard shortcuts](../reference/keyboard.md) — full quick-reference table of all shortcuts
- [Slash commands](../reference/slash-commands.md) — all built-in commands with descriptions and aliases
- [Sessions and context](./sessions.md) — how to resume sessions, compress context, and export conversations
