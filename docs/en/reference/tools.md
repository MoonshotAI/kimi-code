# Built-in Tools

Built-in tools are the tool set provided by Kimi Code CLI alongside its core engine — no MCP server installation required. The Agent automatically selects and calls these tools based on the task at hand during each conversation; users can inspect the details of each tool call through the approval interface.

Compared to MCP tools, built-in tools are managed directly by the runtime, their lifecycle is bound to the session, and no external process is required. Both follow the same unified approval mechanism: **read-only tools** (such as `Read`, `Grep`, `Glob`) are automatically allowed by default, while **write and execution tools** (such as `Write`, `Edit`, `Bash`) require user approval by default. In Ask When Needed mode, approval for regular tool calls is skipped; Plan mode exit approval is not affected.

## File Tools

File tools handle reading, writing, and searching the local filesystem — the foundation for code analysis and modification tasks.

| Tool | Default Approval | Description |
| --- | --- | --- |
| `Read` | Auto-allow | Read a text, image, or video file |
| `Write` | Requires approval | Create or overwrite a file |
| `Edit` | Requires approval | Precise string replacement |
| `Grep` | Auto-allow | Full-text search powered by ripgrep |
| `Glob` | Auto-allow | Find files by glob pattern |

**`Read`** accepts a file path (`path`) pointing to a text, image, or video file, or a `kimi-file://` attachment in the current session. For text files, it also accepts optional `line_offset` (starting line number; negative values count from the end), `column_offset` (zero-based position within the first line of a forward read), `n_lines` (requested number of source lines), and `max_chars` (maximum characters in the result, including line numbers and status); these four options have no effect on images and videos. Omitting `n_lines` reads toward the end of the file. The default and the most a call can request are both 100,000 characters, and a call also stops at about a quarter of the maximum in estimated tokens (25,000 by default), so text with many non-ASCII characters, such as Chinese, returns fewer characters per call; both values can be changed in the [`read` configuration](../configuration/config-files.md#read). When a call names a range, with `n_lines` or a negative `line_offset`, and the lines that fit within `max_chars` still exceed the token limit, `Read` returns an error that suggests a range that fits instead of returning part of it; a range cut short only by `max_chars` still returns a page with `Next Read` arguments. Characters and column offsets use JavaScript string length in the displayed text, excluding the line-number prefix for column offsets: common letters and Chinese characters count as one, while many emoji count as two.

`Read` prefers complete lines and its results are not shortened again by the general tool-output limit. A status block follows the content unless the whole file was returned with nothing to report. A line that cannot fit on its own page is returned in fragments; the status reports the column range and `Next Read` arguments to retrieve the rest without raising the budget. Join fragments of the same line without adding a newline. A partial line remains in the requested `n_lines` range until its ending is returned. Invalid column positions return an error rather than skipping content.

Tail reads return the newest complete lines in the requested range first. If no complete line fits, the result includes forward `Next Read` arguments for the unread range; `column_offset` cannot be combined with a negative `line_offset`. Continuation positions refer to the current file contents, so start a new read if the file changes. If a tail read reports that the file changed during reading, retry against the updated file. UTF-16 LE/BE files up to 10 MiB are checked with strict decoding first. If decoding fails, `Read` returns readable text with malformed sequences replaced by `�`, and every page warns that decoding was lossy and the text may differ from the original. The warning counts toward the character budget; a literal `�` in a valid file does not trigger it.

When `path` points to an image or video, `Read` sends it to the model as multimodal content, up to 100 MB, as long as the current model supports that input type (`image_in` / `video_in`). Image reads store the lossless original and fit it before sending according to how the current model receives images: inline requests compress to `max_edge_px` and `read_byte_budget`, while file-upload requests (such as Kimi models) only scale images above `max_edge_px` (see [`image` configuration](../configuration/config-files.md#image)). Images that cannot be decoded safely are sent as-is when they fit within the provider's inline byte limit; images that exceed the delivery limits (or still exceed them after compression) are omitted and the model is directed to crop or create a smaller copy and read that copy. To inspect fine detail in a large image, the agent crops the region into a separate file with `Bash` or an image-processing tool and reads that file. With Kimi models, the combined duration of all videos in a single request is capped at 500 seconds (including videos from earlier messages); when the total exceeds the cap, older videos are omitted with guidance to trim or split them, so cut long videos into shorter clips with a tool such as `ffmpeg` before reading them.

**`Write`** accepts `path`, `content`, and an optional `mode` (`overwrite` or `append`; defaults to overwrite). Missing parent directories are created automatically; `append` mode appends content to the end of the file without automatically adding a newline. Writing to an existing file — in either `overwrite` or `append` mode — requires a prior `Read` of that file in the session; the write is rejected if the file changed on disk since the last read, while creating a new file is exempt.

**`Edit`** accepts `path`, `old_string` (the exact text to replace), and `new_string` (the replacement text). By default it replaces only one unique match; if the same content appears multiple times in the file, the tool returns an error and suggests using `replace_all: true`. `old_string` and `new_string` must not be identical. The target file must have been read with `Read` earlier in the session, and the edit is rejected if the file changed on disk since that read.

**`Grep`** invokes ripgrep to search file contents, supporting regular expressions (`pattern`), a search path (`path`), file type filtering (`type`, e.g., `ts`, `py`), glob filtering (`glob`), and output mode (`output_mode`: `files_with_matches` / `content` / `count_matches`; defaults to `files_with_matches`). `content` mode supports context lines (`-A`, `-B`, `-C`), case-insensitive matching (`-i`), line numbers (`-n`, default true), and multiline matching (`multiline`). All modes support `offset` + `head_limit` pagination; `head_limit` defaults to 250 and `0` means unlimited. `files_with_matches` lists the most recently modified files first and the other modes are ordered by file path, so consecutive pages line up as long as the files do not change. `glob` follows the same rules as `Glob` below: `*.ts` matches at any depth, a pattern with a slash such as `src/**/*.ts` is relative to `path`, and a leading `!` excludes files. Sensitive files such as `.env` files and private keys are automatically filtered out; set `include_ignored=true` to search files ignored by `.gitignore`, though sensitive files remain filtered.

**`Glob`** matches files in a specified directory (`path`; defaults to the working directory) by glob pattern (`pattern`). Results are sorted by modification time in descending order, returning 100 entries by default. It respects `.gitignore`, `.ignore`, and `.rgignore` by default, and the result says how many matching files were left out. An ignored folder is searched when `path` or the start of the pattern names it, as in `node_modules/react/**`; set `include_ignored=true` to include ignored files everywhere, while sensitive files and version control directories such as `.git` remain filtered. Brace patterns such as `*.{ts,tsx}` are supported, and broad wildcard patterns are allowed.

Use `offset` (default 0) and `head_limit` (default 100) to page through matching paths; the result provides the next offset when more matches are available. Set `head_limit: 0` to remove the match-count limit. The character limit still applies: pages end at a complete path and provide the next offset when necessary. Large pages are saved to a file that the agent can read with `Read`. Each call searches the current filesystem again, so file changes can shift results between pages. Timeouts, unreadable directories, or the output capture limit can still leave the search incomplete; the result warns about these cases, and increasing the offset cannot recover uncollected paths.

Sessions created before media reading moved into `Read` keep the separate **`ReadMediaFile`** tool (auto-allowed by default) when resumed, including its optional `region` and `full_resolution` image controls. In new sessions, media reads go through `Read`, so [permission rules](../configuration/config-files.md#permission) and [hook](../customization/hooks.md) matchers written for `ReadMediaFile` should match `Read` instead.

## Shell

| Tool | Default Approval | Description |
| --- | --- | --- |
| `Bash` | Requires approval | Execute a shell command |

**`Bash`** is the most permission-demanding tool and also the most general-purpose. Parameters:

- `command` (required): the shell command to execute
- `cwd`: working directory
- `timeout`: timeout in milliseconds; foreground default is 60 seconds, maximum is 5 minutes
- `run_in_background`: whether to run as a background task; background tasks have no timeout by default (pass `timeout` in seconds on a background call to set a custom limit, up to 24 hours)
- `description`: background task description; required when `run_in_background=true`

Foreground mode blocks the current turn until the command completes or times out, and the TUI streams stdout and stderr into the running `Bash` tool card while the command is still active. A foreground command that hits its timeout is moved to a background task instead of being killed (with no background timeout by default). Set [`bash_task_timeout_s`](../configuration/config-files.md#background) to a positive number of seconds to apply a default background timeout (`0` or unset = no timeout). Background mode returns a task ID immediately and automatically notifies the Agent when the task finishes. Every execution exposes `KIMI_CODE_SESSION_ID` and `KIMI_CODE_WORKSPACE_ID` for the active session and workspace in the child process environment. stdin is always closed — interactive commands receive EOF immediately. A two-phase termination strategy (SIGTERM → 5-second grace period → SIGKILL) ensures reliable process cleanup when a task is stopped or hits an explicit background timeout. On macOS and Linux, processes that a command leaves behind with `&` or `nohup` can keep running during the session and are ended the same way when the session is closed, archived, or deleted, or when Kimi Code exits; set [`keep_alive_on_exit`](../configuration/config-files.md#background) to `true` to keep them. On Windows, Git Bash is used by default.

### Windows path handling

On Windows, `Bash` runs through Git Bash, a POSIX-compatible environment (it uses Unix-style commands and paths) rather than PowerShell. Pass POSIX-style paths to POSIX programs such as `tar`; otherwise a Windows drive prefix can be interpreted as a remote path (`host:path`).

```sh
# In Git Bash, use a POSIX-style path.
tar -cf /e/work/archive.tar sample.txt

# Do not pass a Windows drive path to a POSIX program such as tar.
# It can be interpreted as a remote path and fail with
# "tar: Cannot connect to E: resolve failed".
tar -cf E:\work\archive.tar sample.txt
```

For commands that require Windows-native path behavior or PowerShell-specific syntax, invoke PowerShell explicitly instead of assuming that `Bash` runs in PowerShell.

## Web Tools

| Tool | Default Approval | Description |
| --- | --- | --- |
| `WebSearch` | Auto-allow | Web search |
| `FetchURL` | Auto-allow | Fetch the content of a specified URL |

**`WebSearch`** accepts `query` (search terms). Requires the host to provide a search implementation; when not injected, the tool does not appear in the tool list.

**`FetchURL`** accepts a single `url` parameter and returns the page content. For HTML pages, the host extracts the body text rather than returning the full HTML; plain text or Markdown pages are passed through directly. Also requires a host-provided implementation. Each call has a 30-second total timeout, covering redirects, response body reading, and fallback fetches.

Both web tools always run from the machine running Kimi Code, even when the session is bound to a [remote environment](../guides/remote-environment.md) — requests never egress from the target environment.

## Plan Mode

| Tool | Default Approval | Description |
| --- | --- | --- |
| `ExitPlanMode` | Auto-allow (requires user to confirm the plan) | Exit Plan mode and submit the plan |

Plan mode is a constrained working state that only the user can turn on (`Shift-Tab` or `/plan`); the agent has no tool to enter it. Once it is on, the main agent's `Write` and `Edit` are restricted to writing the current plan file only (sub-agents are not), and `TaskStop`, `CronCreate`, and `CronDelete` are blocked entirely. All other tools (including `Bash` and MCP tools) are still governed by the current permission rules; see [Plan mode](../guides/interaction.md#plan-mode) for what each permission mode does.

**`ExitPlanMode`** reads the current plan file, presents the plan to the user for approval in every permission mode, then exits Plan mode. The optional `options` parameter lets the Agent offer 1–3 alternative approaches (each with a `label` and `description`; `label` max 80 characters) for the user to choose from during approval. Labels must be unique and cannot use reserved words such as `Approve`, `Reject`, `Reject and Exit`, or `Revise`.

## State Management

| Tool | Default Approval | Description |
| --- | --- | --- |
| `TodoList` | Auto-allow | Manage a task to-do list |

**`TodoList`** maintains a visible subtask list across multi-step operations; state is stored within the Agent session. The `todos` parameter accepts an array where each item has a `title` and `status` (`pending` / `in_progress` / `done`). Omitting `todos` queries the current list; passing an empty array clears it.

## Collaboration Tools

Collaboration tools handle inter-Agent coordination, user interaction, and Skill invocation.

| Tool | Default Approval | Description |
| --- | --- | --- |
| `Agent` | Auto-allow | Spawn a sub-Agent to execute a subtask |
| `AgentSwarm` | Auto-allow; runs only in swarm mode | Launch item-based subagents or resume existing subagents |
| `AskUserQuestion` | Auto-allow | Ask the user a question to gather structured input |
| `NotifyUser` | Auto-allow | Show the user a short progress update mid-turn |
| `Skill` | Auto-allow | Invoke a registered inline Skill |

**`Agent`** delegates a subtask to a sub-Agent.

| Parameter | Requirement | Description |
| --- | --- | --- |
| `prompt` | Required | Complete task description |
| `description` | Required | A 3–5 word short summary |
| `subagent_type` | Optional | Agent profile; defaults to `coder` |
| `resume` | Optional | ID of an existing Agent to resume; mutually exclusive with `subagent_type` |
| `run_in_background` | Optional | Defaults to false |
| `model` | Optional | A [subagent model pool](../configuration/config-files.md#subagent-model-pool) alias announced via system reminder; rejected without a configured pool or when resuming |

Without `model`, the subagent binds the pool's only candidate; when the pool has two or more candidates, `model` is required. Without a configured pool, subagents always inherit the caller's model.

Agent tasks time out after 2 hours by default. Configure the limit with `[subagent] timeout_ms` in `config.toml` or the `KIMI_SUBAGENT_TIMEOUT_MS` environment variable. A value of `0` means no timeout. Print mode started with `kimi -p` defaults to no timeout.

In foreground mode, the parent Agent waits for the sub-Agent to complete before continuing. In background mode, a task ID is returned immediately and the result is automatically delivered back to the main Agent via a synthetic User message when done. If a subagent is stopped, times out, or fails before it finishes, the parent Agent still receives the text the subagent wrote during that run, marked as incomplete.

When several foreground `Agent` calls run in the same step, the TUI groups them and shows each subagent's running, waiting, completed, or failed status with elapsed time. See [Agent & Sub-Agents](../customization/agents.md) for details.

**`AgentSwarm`** launches subagents from a shared `prompt_template` and an `items` array, resumes existing subagents through `resume_agent_ids`, or combines both in one call. It runs only while swarm mode is on, which you enable with `/swarm` or by setting [`KIMI_CODE_SWARM`](../configuration/env-vars.md#runtime-switches) to a truthy value so new sessions start with swarm mode on. Calls made while swarm mode is off are rejected and no subagents start.

| Parameter | Requirement | Description |
| --- | --- | --- |
| `prompt_template` | Required for new items | Template that must contain the <code v-pre>{{item}}</code> placeholder |
| `items` | Required for new items | Each item replaces the placeholder and launches one new subagent |
| `resume_agent_ids` | Optional | Existing subagents to resume; can be combined with `items` |
| `subagent_type` | Optional | Profile used by every spawned subagent; defaults to `coder` |
| `model` | Optional | A [subagent model pool](../configuration/config-files.md#subagent-model-pool) alias for item-spawned subagents; rejected without a configured pool |

Without `model`, item-spawned subagents bind the pool's only candidate; when the pool has two or more candidates, `model` is required. Without a configured pool, they inherit the caller's model. Resumed subagents keep their own model. Passing `model` without `items` is rejected.

Without `resume_agent_ids`, the tool requires at least 2 items. With `resume_agent_ids`, it can resume one or more existing subagents. The tool supports up to 128 total subagents, waits for all of them to finish, and returns an aggregated report.

Each subagent times out after 2 hours by default. Configure the limit with [`[swarm] timeout_ms`](../configuration/config-files.md#swarm) in `config.toml` or the `KIMI_CODE_SWARM_TIMEOUT_MS` environment variable. A value of `0` means no timeout. Print mode started with `kimi -p` defaults to no timeout. A timed-out subagent is aborted and marked as failed in the aggregated report.

In the TUI, foreground swarms show a live `Agent swarm` progress panel above the input box. If a model response calls `AgentSwarm`, that call must be the only tool call in the response. To run multiple swarms, call one, wait for its result, then call the next, or combine the work into one swarm when a single template can cover it.

While swarm mode is on, `AgentSwarm` is auto-approved. Permission rules match it by tool name only; argument patterns such as `AgentSwarm(swarm)` are not supported.

`AgentSwarm` starts one subagent first so later requests can reuse the cached prompt prefix. The second starts as soon as the first receives streaming model output, immediately if the first fails early, or after 10 seconds if the first has not finished. Then one more starts every 700 ms. If the provider rate-limits a request, `AgentSwarm` switches to its retry schedule even during warmup.

Set `KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY` to a positive integer to cap how many subagents run at the same time, or leave it unset for no cap. A value that is not a positive integer makes the `AgentSwarm` call fail immediately.

**`AskUserQuestion`** asks the user a structured multiple-choice question — useful for disambiguation or option selection. The `questions` parameter accepts 1–4 questions; each question requires `question` (ending with `?`), `options` (2–4 choices, each with a `label` and `description`), and optional `header` (max 12 characters) and `multi_select` (defaults to false). An "Other" option is appended automatically. In Kimi Code for VS Code, multi-question prompts provide Back navigation and preserve previously selected or custom answers while moving between questions. Setting `background` to true starts a background question task and returns a task ID immediately; the question stays open after the turn ends, and the answer is delivered to the Agent as a notification once the user responds. When the host does not support interactive questioning, a failure message is returned and the Agent should ask the user directly in a text reply instead.

**`NotifyUser`** lets the main agent and subagents post progress updates without ending the turn. Each update has an optional `title` — one short line that is shown on its own wherever space is tight — and a `message` with the details in light Markdown. An update appears only after a successful tool result confirms it was displayed; failed, interrupted, or suppressed calls are not shown, and the transcript keeps whether each call displayed an update. Important findings still belong in the final reply or the subagent's handoff.

In the TUI, updates appear in the `Updates` panel above the input box, grouped by agent. Press `Ctrl-N` (or click the panel in fullscreen mode) to browse them. The panel folds when the turn ends and resets for the next main-agent turn.

In the desktop app and the web UI (`kimi web`), each update appears in the conversation as a progress row showing its title; click it to read the message.

The feature is experimental and off by default across surfaces, with separate profile buckets so CLI (`kimi` and `kimi web`) and Desktop toggles do not overwrite each other: in the TUI or `kimi web`, enable **NotifyUser tool** / **Progress updates** in `/lab` or Settings > Lab, set `[experimental.cli] notify_user = true` in `config.toml`, or set `KIMI_CODE_EXPERIMENTAL_NOTIFY_USER=1`; in the desktop app, enable **Progress updates** in Settings > Lab or set `[experimental.desktop] notify_user = true` in `config.toml`. Changes apply to sessions created afterwards; sessions created while it is disabled have neither the tool nor its prompt guidance.

Existing sessions keep their notification tool availability and prompt unchanged, including after reopening. Turning the feature off hides the progress UI; any existing `NotifyUser` calls finish normally and report that the update was not displayed. Turning it back on restores display for sessions that already have the tool. If a session was created with the feature disabled, start a new session to use updates.

**`Skill`** allows the Agent to actively invoke a registered inline-type Skill. Accepts `skill` (the Skill name) and optional `args` (additional argument text). Only `type = "inline"` Skills can be called via this tool; Skills with `disableModelInvocation: true` are rejected. See [Agent Skills](../customization/skills.md) for details.

## Background Tasks

Background task tools manage tasks started via `Bash`, `Agent`, or `AskUserQuestion`. When a task reaches a terminal state, its status and output (inlined directly when 2 KB or smaller, otherwise a saved output path; for questions, the answer itself) are automatically delivered back to the Agent; use `TaskList` to enumerate current tasks and `TaskOutput` to read incremental output or wait for a result inside the current turn. After a context compaction, the Agent receives a reminder listing background tasks that are still running.

| Tool | Default Approval | Description |
| --- | --- | --- |
| `TaskList` | Auto-allow | List background tasks |
| `TaskOutput` | Auto-allow | Read incremental output of a background task, or wait for background tasks to finish |
| `TaskStop` | Requires approval | Stop a running background task |

**`TaskList`** returns the list of background tasks with `task_id`, status, description, human-readable `Wall time`, ISO `started_at` (and `ended_at` once finished), and `output_size_bytes`. Optional parameters: `active_only` (defaults to true; lists only running tasks) and `limit` (defaults to 20; range 1–100, with a note when more tasks exist).

**`TaskOutput`** reads a background task's output immediately or waits until a task finishes, the timeout expires, or a steer message arrives. The `timeout` parameter is in seconds, from 0 to 1500 (25 minutes). With the default `timeout` of `0`, you must specify `task_id`. A running task returns a non-blocking snapshot (`output_status: snapshot`).

With `task_id`, the first preview shows up to the last 32 KiB of the log in `[new_output]`. It can include the preceding lines in `[earlier_context]`. Later reads show up to the last 32 KiB of new output and can repeat previously seen lines in `[old_output]`. Both context sections are limited to 20 lines and 4 KiB each.

A timeout is not an error. The result lists the tasks still running. If the wait times out or is interrupted, you still get the latest output for the specified task. To see omitted text, use `Read` to page through the full log at `output_path`. Calling `TaskOutput` again won't retrieve the skipped text.

Without `task_id`, a positive `timeout` waits for any task running at the time of the call to finish. If none are running, the call returns immediately.

**`TaskStop`** accepts a `task_id` and an optional `reason` (defaults to `Stopped by TaskStop`) and returns the task status. It's safe to call on a task that has already ended. After stopping a background subagent, call `TaskOutput` with the same `task_id` to read any text the subagent wrote, marked as incomplete. If the user asks to continue the work, call `Agent` with `resume` set to the `agent_id` from the original `Agent` response.

In the terminal, pressing `Enter` while the agent waits in a positive-timeout `TaskOutput` call steers the message into the turn, and messages already queued when the wait starts are steered in automatically too. If the queue holds a shell command or skill, automatic steering is skipped and the queue and new input stay queued until the turn ends. Press `Ctrl-S` to manually steer non-shell inputs from the editor and the queue. Steered text stays faded until the agent reads it, even if an interrupted turn carries it into a later turn. Background tasks keep running and still notify the agent on completion.

## Scheduled Tasks

Scheduled task tools allow the Agent to re-inject a prompt into the current session at a future time — either as a one-time reminder or as a recurring cron-triggered task (periodic checks, daily reports, deployment monitoring, etc.). Schedules are bound to the session and remain active when you resume it with `kimi --session`, but are not carried into a brand-new session. A single session can hold at most 50 active scheduled tasks. Set `KIMI_DISABLE_CRON=1` to disable them entirely; see [Environment Variables](../configuration/env-vars.md#runtime-switches).

| Tool | Default Approval | Description |
| --- | --- | --- |
| `CronCreate` | Requires approval | Schedule a prompt to fire at a future time |
| `CronList` | Auto-allow | List scheduled tasks |
| `CronDelete` | Requires approval | Cancel a scheduled task |

**`CronCreate`** accepts `cron` (a standard 5-field cron expression in the user's local timezone: `minute hour day-of-month month day-of-week`), `prompt` (the text to inject when triggered; UTF-8 limit 8 KB), and optional `recurring` (defaults to `true`; pass `false` for a one-time reminder that auto-deletes after firing). On success, returns an 8-hex-digit `id`, a human-readable `humanSchedule` (e.g., `every 5 minutes`), and `nextFireAt` (the ISO timestamp of the next fire time).

To prevent all users from firing at the same time on the hour, the scheduler applies deterministic jitter: recurring tasks are shifted forward by `min(10% of the period, 15 minutes)`; one-time tasks that fall exactly on `:00` or `:30` are moved forward by up to 90 seconds. If the scheduler misses several fire times (e.g., because the laptop was sleeping), it fires only once on wake-up — the prompt is wrapped in a `<cron-fire>` envelope with a `coalescedCount`. Recurring tasks that have been alive for more than 7 days fire one final time with `stale="true"` and are then automatically deleted; call `CronCreate` again to keep them.

**`CronList`** is a read-only tool that accepts no parameters. It returns one record per active task with fields: `id`, `cron`, `humanSchedule`, `nextFireAt`, `recurring`, `ageDays`, and `stale`. Records are separated by `---` and sorted by schedule time.

**`CronDelete`** accepts a single `id`. For recurring tasks, all future fires stop immediately; for one-time tasks, the pending fire is cancelled. One-time tasks that have already fired are auto-deleted, so calling `CronDelete` on an already-fired one-time task returns `No cron job with id ...`. Deletion is irreversible — use `CronCreate` again to restore. `CronDelete` is also blocked in Plan mode.

## Next steps

- [Agent & Sub-Agents](../customization/agents.md) — Scheduling mechanics and context isolation for the `Agent` tool
- [Hooks](../customization/hooks.md) — Trigger local scripts before and after tool calls
- [Slash Commands](./slash-commands.md) — Quick reference for TUI built-in control commands
- [Remote environments](../guides/remote-environment.md) — Creation-time environment binding and declared environments
