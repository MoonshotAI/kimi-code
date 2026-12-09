# Built-in Tools

Built-in tools are the tool set provided by Kimi Code CLI alongside its core engine — no MCP server installation required. The Agent automatically selects and calls these tools based on the task at hand during each conversation; users can inspect the details of each tool call through the approval interface.

Compared to MCP tools, built-in tools are managed directly by the runtime, their lifecycle is bound to the session, and no external process is required. Both follow the same unified approval mechanism: **read-only tools** (such as `Read`, `Grep`, `Glob`) are automatically allowed by default, while **write and execution tools** (such as `Write`, `Edit`, `Bash`) require user approval by default. In Ask When Needed mode, approval for regular tool calls is skipped; Plan mode exit approval is not affected.

## File Tools

File tools handle reading, writing, and searching the local filesystem — the foundation for code analysis and modification tasks.

| Tool | Default Approval | Description |
| --- | --- | --- |
| `Read` | Auto-allow | Read a file's contents (text, or images and videos as multimodal content) |
| `Write` | Requires approval | Create or overwrite a file |
| `Edit` | Requires approval | Precise string replacement |
| `Grep` | Auto-allow | Full-text search powered by ripgrep |
| `Glob` | Auto-allow | Find files by glob pattern |
| `RepoMap` | Auto-allow | List the paths tracked by git in a repository subtree |
| `Memory` | Requires approval | Search and manage the markdown memory under `~/.kimi-code/memory` |
| `Knowledge` | Requires approval | Search and maintain the project's local knowledge base |
| `Workflow` | Requires approval | Run multi-phase agent workflows in the background |
| `lsp` | Requires approval | Semantic navigation through a language server (experimental) |
| `MemoryGraph` | Requires approval | Read and write the experimental associative memory |

**`Read`** accepts a file path (`path`) plus optional `line_offset` (starting line number; negative values count from the end), `column_offset` (zero-based position within the first line of a forward read), `n_lines` (requested number of source lines), and `max_chars` (maximum characters in the result, including line numbers and status). Omitting `n_lines` reads toward the end of the file. The default and the most a call can request are both 100,000 characters, and a call also stops at about a quarter of the maximum in estimated tokens (25,000 by default), so text with many non-ASCII characters, such as Chinese, returns fewer characters per call; both values can be changed in the [`read` configuration](../configuration/config-files.md#read). When a call names a range, with `n_lines` or a negative `line_offset`, and the lines that fit within `max_chars` still exceed the token limit, `Read` returns an error that suggests a range that fits instead of returning part of it; a range cut short only by `max_chars` still returns a page with `Next Read` arguments. Characters and column offsets use JavaScript string length in the displayed text, excluding the line-number prefix for column offsets: common letters and Chinese characters count as one, while many emoji count as two.

`Read` prefers complete lines and its results are not shortened again by the general tool-output limit. A status block follows the content unless the whole file was returned with nothing to report. A line that cannot fit on its own page is returned in fragments; the status reports the column range and `Next Read` arguments to retrieve the rest without raising the budget. Join fragments of the same line without adding a newline. A partial line remains in the requested `n_lines` range until its ending is returned. Invalid column positions return an error rather than skipping content.

Tail reads return the newest complete lines in the requested range first. If no complete line fits, the result includes forward `Next Read` arguments for the unread range; `column_offset` cannot be combined with a negative `line_offset`. Continuation positions refer to the current file contents, so start a new read if the file changes. If a tail read reports that the file changed during reading, retry against the updated file. UTF-16 LE/BE files up to 10 MiB are checked with strict decoding first. If decoding fails, `Read` returns readable text with malformed sequences replaced by `�`, and every page warns that decoding was lossy and the text may differ from the original. The warning counts toward the character budget; a literal `�` in a valid file does not trigger it.

Image and video files are sent to the model as multimodal content instead of text (up to 100 MB), which requires a model with the matching vision capabilities (`image_in` / `video_in`). Image reads are compressed to the configured model limits by default; `region` views a rectangle of the original image at full fidelity, and `full_resolution` skips downscaling when the file fits the per-image byte limit. If automatic compression cannot meet those limits safely, the tool returns an error without sending the original image and directs the model to create and read a smaller copy.

**`Write`** accepts `path`, `content`, and an optional `mode` (`overwrite` or `append`; defaults to overwrite). Missing parent directories are created automatically; `append` mode appends content to the end of the file without automatically adding a newline. Writing to an existing file — in either `overwrite` or `append` mode — requires a prior `Read` of that file in the session; the write is rejected if the file changed on disk since the last read, while creating a new file is exempt.

**`Edit`** accepts `path`, `old_string` (the exact text to replace), and `new_string` (the replacement text). By default it replaces only one unique match; if the same content appears multiple times in the file, the tool returns an error and suggests using `replace_all: true`. `old_string` and `new_string` must not be identical. The target file must have been read with `Read` earlier in the session, and the edit is rejected if the file changed on disk since that read.

**`Grep`** invokes ripgrep to search file contents, supporting regular expressions (`pattern`), a search path (`path`), file type filtering (`type`, e.g., `ts`, `py`), glob filtering (`glob`), and output mode (`output_mode`: `files_with_matches` / `content` / `count_matches`; defaults to `files_with_matches`). `content` mode supports context lines (`-A`, `-B`, `-C`), case-insensitive matching (`-i`), line numbers (`-n`, default true), and multiline matching (`multiline`). All modes support `offset` + `head_limit` pagination; `head_limit` defaults to 250 and `0` means unlimited. Sensitive files such as `.env` files and private keys are automatically filtered out; set `include_ignored=true` to search files ignored by `.gitignore`, though sensitive files remain filtered.

**`Glob`** matches files in a specified directory (`path`; defaults to the working directory) by glob pattern (`pattern`). Results are sorted by modification time in descending order, returning 100 entries by default. It respects `.gitignore`, `.ignore`, and `.rgignore` by default; set `include_ignored=true` to include ignored files such as build outputs, while sensitive files remain filtered. Brace patterns such as `*.{ts,tsx}` are supported, and broad wildcard patterns are allowed.

Use `offset` (default 0) and `head_limit` (default 100) to page through matching paths; the result provides the next offset when more matches are available. Set `head_limit: 0` to remove the match-count limit. The character limit still applies: pages end at a complete path and provide the next offset when necessary. Large pages are saved to a file that the agent can read with `Read`. Each call searches the current filesystem again, so file changes can shift results between pages. Timeouts, unreadable directories, or the output capture limit can still leave the search incomplete; the result warns about these cases, and increasing the offset cannot recover uncollected paths.

**`RepoMap`** lists the paths tracked by git in this repository, as recorded at HEAD. Parameters: `path` (optional path prefix, given relative to the repository root; when nothing matches there, it is also tried relative to the working directory) and `depth` (how deep to list below the prefix — depth 1 returns the direct children, depth 2 their children, and so on; defaults to 3). The output is the raw git path list, so it reflects the committed tree rather than untracked or ignored files in the working directory. It is capped, and the last line reports how many paths were left out. The tool is experimental and only available when the `git_memory` experimental flag is enabled and the working directory is inside a git repository.

**`MemoryGraph`** reads and writes the experimental associative memory, which records what you write as atomic units, learns the associations between them, and injects related memories into the context on each turn. Actions:

- `write` — record a note. It is split into atomic units and associated with whatever it resembles.
- `recall` — return the atoms and concepts related to a `query` cue.
- `pin` / `forget` — mark an atom or concept as important so it does not fade, or remove it from recall along with its associations (a forgotten atom keeps a tombstone for history recall).
- `list` / `export` — inspect what the memory holds, or write everything to `memory-export.json` in the working directory.
- `replay` — re-consolidate memories that were contradicted, highest priority first.
- `propose` / `approve` — suggest a memory-code rule, then accept it into the code file.
- `label` — replace a concept's generated label with one you wrote.
- `reconsolidate` — write new evidence onto a recalled memory; when the evidence contradicts it, the old memory is superseded rather than deleted.
- `audit` / `stats` / `explain` — show the audit log, the counts, and why a cue recalled what it did.
- `rebuild` — replay every note to rebuild the graph from scratch.

Writes default to the current project; `scope: "global"` records something that should hold across projects, and reads search both scopes by default. The tool is only available when the `associative_memory` experimental flag is enabled.

**`Memory`** searches and manages the markdown memory under `~/.kimi-code/memory/`, organized by scope: `global` (cross-project knowledge), `project` (keyed by the repository, so it survives a re-clone or a move) and `session`. Actions: `search` (full-text; every project and session unless `scope` is given), `read`, `write` (defaults to `project`, never writes outside the scope you name), `list`, `delete`, `log` (the memory repository's recent commits, newest first) and `revert` (roll one commit back by the full `sha` that `log` reports; a short sha is rejected, and the search index is resynchronised before the call returns).

When the `git_memory` experimental flag is enabled, `write` additionally requires the content to cite a real commit — a 7–40 character hex string that `git cat-file` resolves in the working directory or in the memory repository — and both writes and deletes are committed to that repository, which is what makes `log` and `revert` meaningful. The tool is available while the `associative_memory` experimental flag is off.

**`Knowledge`** works on the local knowledge base for the current project — coding standards, pitfalls, architecture decisions and workflow rules. It is queried automatically before each turn to inject the relevant standards, and its actions work it directly: `search` (by query, file path or tags), `add` (record a standard or pitfall you discovered), `confirm` (promote an AI-learned entry to confirmed) and `reject` (drop an incorrect or outdated one). Use it for project-specific rules, not general knowledge, per-session preferences, or anything already in `AGENTS.md`.

**`Workflow`** runs multi-phase orchestrated agent workflows. `run` launches one — by `name` for a registered workflow, or by an inline `script` — and returns a `run_id` immediately, with the result delivered as a notification when the workflow ends; the script runs under a 30-minute default deadline counted from launch across the whole script, and `deadline_ms` raises or lowers it for a single run. `status` checks progress, `wait` blocks until the run finishes, and `cancel` stops it.

**`lsp`** runs a Language Server Protocol operation at a position in a file and returns the result as text: `goToDefinition`, `findReferences`, `goToImplementation` and `hover`. Positions are one-based (line 1 is the first line, character 1 the first UTF-16 code unit) and the file must be inside the session workspace. A language server must be configured for the file's extension in the `[lsp]` config section; with none, the tool reports how to configure one. The tool is experimental and only registered when the `lsp` experimental flag is enabled.

## Session History

| Tool | Default Approval | Description |
| --- | --- | --- |
| `session_query` | Requires approval | Search prior session history and trace fork lineage |

**`session_query`** searches the workspace's own session history. It is available to the main agent only, and takes one `operation`:

- `session_search` — full-text search across the workspace's sessions. `query` is a literal phrase, not query syntax; results rank sessions by the strongest matching event and include a bounded snippet. Filters: `session_ids`, `created_at_from` / `created_at_to` (inclusive ISO 8601), `parent_session_ids`, `include_root_sessions`, `availability` (`live` / `persisted`), and the event bounds `event_seq_from` / `event_seq_to` / `event_time_from` / `event_time_to` / `event_types`.
- `event_search` — full-text search within one session's events; omit `session_id` for the current session. Same query semantics, with optional `seq_from` / `seq_to` / `time_from` / `time_to` / `event_types` bounds.
- `session_trace` — fork lineage of one session (omit `session_id` for the current session): the ancestor chain and descendant trees.

Results are capped at 20 entries per call; narrow the query or add filters to find more.

## Shell

| Tool | Default Approval | Description |
| --- | --- | --- |
| `Bash` | Requires approval | Execute a shell command |
| `PowerShell` | Requires approval | Execute a PowerShell script natively (Windows only) |
| `run_code` | Requires approval | Run a TypeScript/JavaScript program in an isolated subprocess |

**`Bash`** is the most permission-demanding tool and also the most general-purpose. Parameters:

- `command` (required): the shell command to execute
- `cwd`: working directory
- `timeout`: timeout in seconds; foreground default is 60 seconds, maximum is 5 minutes
- `run_in_background`: whether to run as a background task; background tasks default to a 10-minute timeout (no timeout by default in print mode `kimi -p`)
- `description`: background task description; required when `run_in_background=true`
- `disable_timeout`: whether to remove the timeout limit for background tasks

Foreground mode blocks the current turn until the command completes or times out, and the TUI streams stdout and stderr into the running `Bash` tool card while the command is still active. By default, a foreground command that hits its timeout is not killed — it keeps running as a background task (bounded by the 600s default background timeout); to restore kill-on-timeout, set [`bash_auto_background_on_timeout`](../configuration/config-files.md#task) to `false` under `[task]`. The 600s background default is configurable via [`bash_task_timeout_s`](../configuration/config-files.md#task) (`0` = no timeout) and defaults to no timeout in print mode (`kimi -p`). Background mode returns a task ID immediately and automatically notifies the Agent when the task finishes. Every execution exposes `KIMI_CODE_SESSION_ID` and `KIMI_CODE_WORKSPACE_ID` for the active session and workspace in the child process environment. stdin is always closed — interactive commands receive EOF immediately. A two-phase termination strategy (SIGTERM → 5-second grace period → SIGKILL) ensures reliable process cleanup when a task is stopped or hits its background timeout. On Windows, the shell resolution order — the bundled bash payload (`kimi shells provision --bash`), auto-detected Git Bash or MSYS2 bash, and the `KIMI_SHELL_PATH` override — is listed under [Environment Variables](../configuration/env-vars.md). Bash invocations on Windows prepend `/usr/local/bin:/usr/bin:/bin` to `PATH` so MSYS2/Git Bash tools are always found.

**`PowerShell`** (Windows only) executes PowerShell scripts as a direct PowerShell process — not routed through bash — so output encoding stays clean UTF-8 even for non-ASCII text. Prefer it over invoking `powershell.exe` / `pwsh` from `Bash`, and for registry, services, winget, and other Windows-native tasks. Parameters mirror `Bash` (`command` (required), `cwd`, `timeout`, `run_in_background`, `description`, `disable_timeout`); foreground and background timeout defaults are the same. The script is passed as a single encoded payload, so quoting is handled for you; each call runs a fresh non-interactive process (`-NoProfile -NonInteractive`). The executable resolution order, including the `KIMI_PWSH_PATH` override and the bundled pwsh payload (`kimi shells provision --pwsh`), is listed under [Environment Variables](../configuration/env-vars.md).

**`run_code`** runs a TypeScript/JavaScript program in an isolated subprocess and returns its console output and completion value. Parameters: `code` (required; the program body runs as an async function, so top-level `await` and `return` work) and `timeout_ms` (default `30000`, between `1000` and `120000`). Each call spawns a fresh subprocess — no state survives between calls — and the subprocess runs under a memory cap. The completion value must be JSON-serializable; functions, classes, and circular structures fail. The subprocess is a soft isolation boundary, not a security sandbox: treat model-written code with the same trust level as a Bash command, and prefer this tool over Bash for pure computation, data transformation, and parsing that does not need shell features.

## Web Tools

| Tool | Default Approval | Description |
| --- | --- | --- |
| `WebSearch` | Auto-allow | Web search |
| `FetchURL` | Auto-allow | Fetch the content of a specified URL |

**`WebSearch`** accepts `query` (search terms). Requires the host to provide a search implementation; when not injected, the tool does not appear in the tool list.

**`FetchURL`** accepts a single `url` parameter and returns the page content. For HTML pages, the host extracts the body text rather than returning the full HTML; plain text or Markdown pages are passed through directly. Also requires a host-provided implementation. Each call has a 30-second total timeout, covering redirects, response body reading, and fallback fetches.

## Plan Mode

| Tool | Default Approval | Description |
| --- | --- | --- |
| `ExitPlanMode` | Auto-allow (requires user to confirm the plan) | Exit Plan mode and submit the plan |

Plan mode is a constrained working state: once entered, `Write` and `Edit` are restricted to writing the current plan file only, and `TaskStop`, `CronCreate`, and `CronDelete` are blocked entirely. All other tools (including `Bash`) are still governed by the current permission rules.

**`ExitPlanMode`** reads the current plan file, presents the plan to the user for approval in every permission mode, then exits Plan mode. The optional `options` parameter lets the Agent offer 1–3 alternative approaches (each with a `label` and `description`; `label` max 80 characters) for the user to choose from during approval. Labels must be unique and cannot use reserved words such as `Approve`, `Reject`, `Reject and Exit`, or `Revise`.

## Spec Mode

| Tool | Default Approval | Description |
| --- | --- | --- |
| `EnterSpecMode` | Auto-allow | Enter Spec mode |
| `ExitSpecMode` | Auto-allow (requires user to confirm the spec) | Submit the spec for preflight review and start the spec-goal run |
| `SpecSubmitForReview` | Auto-allow | Submit the implementation for independent verification during a spec-goal run |

Spec mode agrees a written contract before any code changes. It differs from Plan mode in what it leaves behind: a plan is a per-session scratch file, while a spec is a set of documents written into `specs/<id>/` **inside your repository**, so they are committed with the code and read again by later sessions and teammates.

Spec mode is a constrained working state: once entered, writes are restricted to the current spec directory, and `TaskStop`, `CronCreate` and `CronDelete` are blocked entirely, because they would mutate work that outlives the spec. All other tools (including `Bash`) are still governed by the current permission rules. Writes that resolve outside the spec directory — including through a symlink — are rejected.

Spec mode requires three documents, and `ExitSpecMode` is rejected while any of them is missing or blank:

- `requirements.md` — what to build: the goal, who it is for, the boundaries, and what is explicitly out of scope.
- `design.md` — how to build it: the concrete approach, the constraints, and the alternatives rejected.
- `tasks.md` — how to verify it: work split small enough to finish and to check, each task carrying `Covers:` and `Verify:` / `Pass:` / `Evidence:` / `Report:` acceptance details.

A fourth file, `progress.md`, is a working note that records implementation progress after approval. It is optional and never gates `ExitSpecMode`; it is meant for whoever reads the spec next.

**`EnterSpecMode`** accepts no parameters; upon success it returns workflow guidance and the spec directory path. Entering while spec mode is already active is rejected.

**`ExitSpecMode`** validates the acceptance structure, runs an independent draft preflight, and presents the three documents to the user for approval. Blocking preflight findings return to the Agent without showing the approval dialog. Rejecting the review keeps spec mode active so the Agent can revise; "Reject and Exit" deactivates spec mode without approval. The optional `options` parameter works exactly as it does for `ExitPlanMode` — 1–3 alternative approaches the user picks between, with the same uniqueness and reserved-word rules. The preflight runs as a visible `draft-reviewer` subagent: its thinking, tool calls and result stream into a live agent card, a status row above the input shows the current phase, and cancelling the turn stops the reviewer.

Approval **freezes** the three documents and starts a persistent **spec-goal run**. The run continues automatically across turns while it implements `tasks.md`, recording progress in `progress.md`; it does not stop to ask whether to continue. When the Agent believes every requirement and task is met, it calls `SpecSubmitForReview` with a Markdown acceptance report covering every task id. A fresh, read-only `spec-verifier` re-runs the checks and inspects the repository; only a pass completes the run. A failed verdict returns the missing items and the run continues. `/spec resume` resumes a blocked run after the blocker is cleared; `/spec off` cancels an active run or discards a blocked one.

In Never Ask mode the spec is preflighted and approved without the interactive dialog; the Agent is told explicitly that the user has not approved it, and the autonomous spec-goal run still starts.

## Goal Mode

| Tool | Default Approval | Description |
| --- | --- | --- |
| `CreateGoal` | Auto-allow | Start a durable goal the agent pursues across turns |
| `GetGoal` | Auto-allow | Read the current goal |
| `SetGoalBudget` | Auto-allow | Set a hard budget on the current goal |
| `UpdateGoal` | Auto-allow | Change the current goal's status |

**`CreateGoal`** starts a durable goal the runtime pursues across multiple turns. Call it only when the user explicitly asks to start a goal or work autonomously toward an outcome, or when a host goal-intake prompt asks for one — not for greetings, ordinary questions, or requests without a checkable end state. When the request is vague, ask for the missing completion criterion first; if the user insists after being warned that the wording is vague or risky, create the goal anyway. `objective` should be concise and reference a long task description by file path. Creating fails when a goal already exists; pass `replace: true` only when the user explicitly wants to abandon the current goal.

**`GetGoal`** reads the current goal: objective, completion criterion, status, each budget with what remains, and the terminal reason once it has stopped. Returns `{ "goal": null }` when there is no current goal.

**`SetGoalBudget`** sets a hard budget for the current goal, and only when the user clearly states one ("stop after 20 turns", "use no more than 500k tokens", "finish within 30 minutes"). Do not invent a limit, and do not set one for vague wording such as "spend some time". Convert a compound time to one unit first: "2 hours and 3 minutes" → `value: 123, unit: "minutes"`.

**`UpdateGoal`** sets the current goal's status. `active` resumes a paused or blocked goal when the user explicitly asks to work on it again. `complete` and `blocked` end autonomous work. Do not call it merely because a slice of work finished — after `complete` or `blocked`, write the completion summary or the blocker explanation in the next message.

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

**`Agent`** delegates a subtask to a sub-Agent. Required parameters: `prompt` (complete task description) and `description` (a 3–5 word short summary). Optional parameters: `subagent_type` (defaults to `coder`), `resume` (ID of an existing Agent to resume; mutually exclusive with `subagent_type`), `run_in_background` (defaults to false), and `model` (a [subagent model pool](../configuration/config-files.md#subagent-model-pool) alias announced via system reminder; rejected without a configured pool or when resuming). Without it, the subagent binds the pool's `default_model`; without a configured pool, subagents always inherit the caller's model. Agent tasks time out after 2 hours by default; the limit is configurable via `[subagent] timeout_ms` in `config.toml` (`0` = no timeout, or the `KIMI_SUBAGENT_TIMEOUT_MS` env var), and defaults to no timeout in print mode (`kimi -p`). In foreground mode the parent Agent waits for the sub-Agent to complete before continuing; in background mode a task ID is returned immediately and the result is automatically delivered back to the main Agent via a synthetic User message when done. If a subagent is stopped, times out, or fails before it finishes, the parent Agent still receives the text the subagent wrote during that run, marked as incomplete. When several foreground `Agent` calls run in the same step, the TUI groups them and shows each subagent's running, waiting, completed, or failed status with elapsed time. See [Agent & Sub-Agents](../customization/agents.md) for details.

**`AgentSwarm`** launches subagents from a shared `prompt_template` and an `items` array, resumes existing subagents through `resume_agent_ids`, or combines both in one call. It runs only while swarm mode is on, and only you can turn swarm mode on (for example with `/swarm`, or by setting the [`KIMI_CODE_SWARM`](../configuration/env-vars.md#environment-switches) environment variable to a truthy value so new sessions start with swarm mode on); when swarm mode is off, the call is rejected and no subagents start. The template must contain the `{{item}}` placeholder; each item replaces that placeholder and launches one new subagent. Pass `subagent_type` to choose the profile used by every spawned subagent in the swarm, or omit it to use `coder`. Pass `model` to run item-spawned subagents on a [subagent model pool](../configuration/config-files.md#subagent-model-pool) alias (rejected without a configured pool). Without it, item-spawned subagents bind the pool's `default_model`; without a configured pool, they inherit the caller's model. Resumed subagents keep their own model, and passing `model` without `items` is rejected. Without `resume_agent_ids`, the tool requires at least 2 items; with `resume_agent_ids`, it can resume one or more existing subagents. The tool supports up to 128 total subagents, waits for all subagents to finish, and returns an aggregated report. Each subagent times out after 2 hours by default; the limit is configurable via [`[swarm] timeout_ms`](../configuration/config-files.md#swarm) in `config.toml` (`0` = no timeout, or the `KIMI_CODE_SWARM_TIMEOUT_MS` env var), and defaults to no timeout in print mode (`kimi -p`). A timed-out subagent is aborted and marked as failed in the aggregated report. In the TUI, foreground swarms show a live `Agent swarm` progress panel above the input box. If a model response calls `AgentSwarm`, that call must be the only tool call in the response; to run multiple swarms, call one `AgentSwarm`, wait for its result, then call the next, or combine the work into one swarm when a single template can cover it. In `manual` permission mode, `AgentSwarm` is auto-approved only while swarm mode is on. Permission rules match `AgentSwarm` by tool name only — argument patterns such as `AgentSwarm(swarm)` are not supported. By default the tool ramps up concurrency without an upper limit (5 subagents start immediately, then 1 more every 700 ms); set `KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY` to a positive integer to cap how many subagents run at the same time during that ramp, or leave it unset for no cap. If it is set to a value that is not a positive integer, the AgentSwarm call fails fast.

**`AskUserQuestion`** asks the user a structured multiple-choice question — useful for disambiguation or option selection. The `questions` parameter accepts 1–4 questions; each question requires `question` (ending with `?`), `options` (2–4 choices, each with a `label` and `description`), and optional `header` (max 12 characters) and `multi_select` (defaults to false). An "Other" option is appended automatically. In Kimi Code for VS Code, multi-question prompts provide Back navigation and preserve previously selected or custom answers while moving between questions. Setting `background` to true starts a background question task and returns a task ID immediately; the question stays open after the turn ends, and the answer is delivered to the Agent as a notification once the user responds. When the host does not support interactive questioning, a failure message is returned and the Agent should ask the user directly in a text reply instead.

**`NotifyUser`** lets the main agent and subagents post progress updates without ending the turn. Each update has an optional `title` — one short line that is shown on its own wherever space is tight — and a `message` with the details in light Markdown. An update appears only after a successful tool result confirms it was displayed; failed, interrupted, or suppressed calls are not shown, and the transcript keeps whether each call displayed an update. Important findings still belong in the final reply or the subagent's handoff.

In the TUI, updates appear in the `Updates` panel above the input box, with one tab per source: the main agent first, then each subagent that posts an update, labeled with its agent type. Press `Ctrl-N` to focus the panel, `←`/`→` to switch tabs, `↑`/`↓` to page through a tab's updates, and `Esc` to leave. Until you focus it, the panel follows the newest update. When the turn ends, the panel folds into a one-line summary that shows the current update's title; the next main-agent turn clears it. New sessions, `/clear`, and reopening a session start with an empty panel.

In the desktop app and the web UI (`kimi web`), each update appears in the conversation as a progress row showing its title; click it to read the message.

The feature is off by default. To enable it, set `KIMI_CODE_EXPERIMENTAL_NOTIFY_USER=1`, put `[experimental] notify_user = true` in `config.toml`, or turn it on in `/experiments` (in the TUI) or in the settings' Lab section (in the desktop app and web UI); this applies to sessions created afterwards. Sessions created while it is disabled have neither the tool nor its prompt guidance.

Existing sessions keep their notification tool availability and prompt unchanged, including after reopening. Turning the feature off hides the panel and disables its shortcuts; any existing `NotifyUser` calls finish normally and report that the update was not displayed. Turning it back on restores display for sessions that already have the tool. If a session was created with the feature disabled, start a new session to use updates. Changing only this flag in `/experiments` does not reload the session.

**`Skill`** allows the Agent to actively invoke a registered inline-type Skill. Accepts `skill` (the Skill name) and optional `args` (additional argument text). Only `type = "inline"` Skills can be called via this tool; Skills with `disableModelInvocation: true` are rejected. Maximum nesting depth is 3 levels. See [Agent Skills](../customization/skills.md) for details.

## Background Tasks

Background task tools manage tasks started via `Bash`, `Agent`, or `AskUserQuestion`. When a task reaches a terminal state, its status and saved output path (or, for questions, the answer itself) are automatically delivered back to the Agent; use `TaskOutput` to check progress early, or `WaitFor` to wait for a result inside the current turn.

| Tool | Default Approval | Description |
| --- | --- | --- |
| `TaskList` | Auto-allow | List background tasks |
| `TaskOutput` | Auto-allow | View the output of a background task |
| `TaskStop` | Requires approval | Stop a running background task |
| `WaitFor` | Auto-allow | Wait for background tasks to finish |

**`TaskList`** returns the list of background tasks. Optional parameters: `active_only` (defaults to true; lists only running tasks) and `limit` (defaults to 20; range 1–100).

**`TaskOutput`** returns the status and output of a task given its `task_id`. The inline preview includes at most the most recent 32 KB of content; the full log is saved to disk, and the tool also returns an `output_path` with a suggestion to use `Read` for paginated access. The call is always non-blocking — it returns the current snapshot immediately, and task completion is delivered via automatic notification.

**`TaskStop`** accepts a `task_id` and optional `reason` (defaults to `Stopped by TaskStop`). Safe to call on tasks that are already in a terminal state. Stopping a subagent task also returns the text the subagent wrote before it stopped, marked as incomplete, and its agent ID so the work can be resumed with `Agent`.

**`WaitFor`** suspends the current turn until a background task finishes, the timeout elapses, or a steer message arrives. Parameters: `timeout` (required, in seconds, max 90) and optional `task_id`. Without `task_id`, the wait ends as soon as any background task that was running at call time finishes; when no background tasks are running, it returns immediately. A timeout is not an error — the result lists the tasks still running, and the Agent can wait again or do other work meanwhile. A new message ends the wait early.

In the terminal, pressing `Enter` while the agent waits steers the message into the turn, and messages already queued when the wait starts are steered in automatically too. If the queue holds a shell command or skill, automatic steering is skipped and the queue and new input stay queued until the turn ends. Press `Ctrl-S` to manually steer non-shell inputs from the editor and the queue. Steered text stays faded until the agent reads it, even if an interrupted turn carries it into a later turn. Background tasks keep running and still notify the agent on completion. A task whose result was reported by `WaitFor` does not also produce an automatic completion notification.

## Scheduled Tasks

Scheduled task tools allow the Agent to re-inject a prompt into the current session at a future time — either as a one-time reminder or as a recurring cron-triggered task (periodic checks, daily reports, deployment monitoring, etc.). Schedules are bound to the session and remain active when you resume it with `kimi --session`, but are not carried into a brand-new session. A single session can hold at most 50 active scheduled tasks. Set `KIMI_DISABLE_CRON=1` to disable them entirely; see [Environment Variables](../configuration/env-vars.md#runtime-switches).

| Tool | Default Approval | Description |
| --- | --- | --- |
| `CronCreate` | Requires approval | Schedule a prompt to fire at a future time |
| `CronList` | Auto-allow | List scheduled tasks |
| `CronDelete` | Requires approval | Cancel a scheduled task |

**`CronCreate`** accepts `cron` (a standard 5-field cron expression in the user's local timezone: `minute hour day-of-month month day-of-week`), `prompt` (the text to inject when triggered; UTF-8 limit 8 KB), and optional `recurring` (defaults to `true`; pass `false` for a one-time reminder that auto-deletes after firing). On success, returns an `id` (a 26-character ULID; 8-hex-digit ids written by older versions are still accepted), a human-readable `humanSchedule` (e.g., `every 5 minutes`), and `nextFireAt` (the ISO timestamp of the next fire time).

To prevent all users from firing at the same time on the hour, the scheduler applies deterministic jitter: recurring tasks are shifted forward by `min(10% of the period, 15 minutes)`; one-time tasks that fall exactly on `:00` or `:30` are moved forward by up to 90 seconds. If the scheduler misses several fire times (e.g., because the laptop was sleeping), it fires only once on wake-up — the prompt is wrapped in a `<cron-fire>` envelope with a `coalescedCount`. Recurring tasks that have been alive for more than 7 days fire one final time with `stale="true"` and are then automatically deleted; call `CronCreate` again to keep them.

**`CronList`** is a read-only tool that accepts no parameters. It returns one record per active task with fields: `id`, `cron`, `humanSchedule`, `nextFireAt`, `recurring`, `ageDays`, and `stale`. Records are separated by `---` and sorted by schedule time.

**`CronDelete`** accepts a single `id`. For recurring tasks, all future fires stop immediately; for one-time tasks, the pending fire is cancelled. One-time tasks that have already fired are auto-deleted, so calling `CronDelete` on an already-fired one-time task returns `No cron job with id ...`. Deletion is irreversible — use `CronCreate` again to restore. `CronDelete` is also blocked in Plan mode.

## Dynamic Tool Loading

When the current model declares the `dynamically_loaded_tools` capability, tools of MCP servers marked `deferred: true` stay out of the top-level tool list and are loaded on demand instead. This tool exists only in that mode; see [MCP — Loading tools on demand](../customization/mcp.md#loading-tools-on-demand).

| Tool | Default Approval | Description |
| --- | --- | --- |
| `select_tools` | Auto-allow | Load deferred MCP tools by exact name, or search them by capability when the name is unknown |

`select_tools` takes either `names` (exact tool names to load) or `query` (a capability search across every loadable tool). A search returns candidates only, so a second call with the exact names is needed before the tools can be called. The loadable names come from the latest `<tools_added>` / `<tools_removed>` / `<tools_relevant>` announcement in the system context.

## GitHub

The GitHub tools talk to the GitHub REST API directly, so the agent can open a pull request, read a diff, or triage issues without you leaving the terminal. They appear in the tool list **only when a token is configured** — set `token` in the `[github]` section of `config.toml`, or export `GITHUB_TOKEN` / `GH_TOKEN`; see [Configuration files](../configuration/config-files.md#github). Without a token, none of the tools below exist and the agent has no way to reach GitHub.

Point the tools at a GitHub Enterprise Server instance instead of GitHub's public API with `base_url` (`[github]` in `config.toml`) or `GITHUB_API_URL`.

Every read-only tool below is auto-approved, like `Read` and `FetchURL`. Every write tool needs your approval in any permission mode other than auto, including the ones that only add a comment.

**Read-only** — 26 tools, auto-approved:

| Tool | Description |
| --- | --- |
| `GitHubGetRepo` | Repository metadata (description, default branch, stars, visibility) |
| `GitHubListBranches` | List branches in a repository |
| `GitHubListCommits` | List commits, optionally filtered by branch/sha or path |
| `GitHubGetCommit` | A single commit, including diff stats and changed files |
| `GitHubGetFileContents` | A file or directory listing; file content comes back base64-encoded in `content` |
| `GitHubGetRef` | A Git reference (branch or tag head) as a SHA, for ref names like `heads/main` |
| `GitHubListIssues` | List issues (excludes pull requests unless combined with search), filterable by state and labels |
| `GitHubGetIssue` | A single issue by number |
| `GitHubListIssueComments` | Comments on an issue or pull request |
| `GitHubListPRs` | List pull requests in a repository |
| `GitHubGetPR` | A single pull request by number |
| `GitHubGetPRDiff` | The unified diff for a pull request |
| `GitHubGetPRFiles` | The files changed in a pull request |
| `GitHubListPRReviewComments` | Review comments (inline code comments) on a pull request |
| `GitHubSearchCode` | Search code across GitHub; supports qualifiers like `repo:owner/name`, `path:`, `language:` |
| `GitHubSearchRepos` | Search repositories; supports qualifiers like `language:`, `stars:>100`, `user:` |
| `GitHubSearchIssues` | Search issues and pull requests; supports `repo:`, `is:pr`, `author:`, `state:` |
| `GitHubListWorkflowRuns` | List GitHub Actions workflow runs for a repository |
| `GitHubGetRepoTree` | List a repository tree recursively (paths, types, sizes, SHAs) without cloning it |
| `GitHubListPRCommits` | List the commits in a pull request |
| `GitHubGetCheckRuns` | List CI check runs for a commit ref (status and conclusion per check) |
| `GitHubListWorkflowRunJobs` | List the jobs of a GitHub Actions workflow run |
| `GitHubGetWorkflowRun` | A single GitHub Actions workflow run |
| `GitHubListReleases` | List releases for a repository |
| `GitHubGetLatestRelease` | The latest published release for a repository |
| `GitHubGetMe` | The authenticated user — useful for verifying the configured token |

**Write** — 12 tools, each requiring approval:

| Tool | Description |
| --- | --- |
| `GitHubCreateIssue` | Open a new issue |
| `GitHubUpdateIssue` | Update an issue (title, body, state, labels, assignees) |
| `GitHubAddIssueComment` | Add a comment to an issue or pull request |
| `GitHubCreatePR` | Open a new pull request |
| `GitHubUpdatePR` | Update a pull request (title, body, state, base branch) |
| `GitHubCreatePRReview` | Submit a review on a pull request (`APPROVE`, `REQUEST_CHANGES`, or `COMMENT`) |
| `GitHubMergePR` | Merge a pull request |
| `GitHubCreateOrUpdateFile` | Create or update a file from plain-text `content` (base64-encoded for you); pass `sha` when updating an existing file |
| `GitHubCreateTree` | Create a Git tree from file entries |
| `GitHubCreateCommit` | Create a commit object for a tree SHA with parent commit SHAs |
| `GitHubUpdateRef` | Move a Git reference to a new commit SHA |
| `GitHubCreateBranch` | Create a new branch pointing at an existing commit SHA |

`GitHubCreateTree`, `GitHubCreateCommit`, and `GitHubUpdateRef` are the low-level Git Data API trio: together they push a multi-file commit through the API without a local clone, and `GitHubCreateBranch` covers the common single-ref case. Prefer `Bash` with `git` for ordinary local work — these tools exist for the cases where there is no clone to work in.

## Tower

Tower tools coordinate a [Tower multi-agent collaboration](../guides/tower.md) run. They register only while the `tower` experimental flag is on, and they are used by the tower worker and reviewer agents that `TowerSpawn` starts — not by the main agent driving the run. None of them is auto-approved, so each call asks unless a permission rule matches.

| Tool | Default Approval | Description |
| --- | --- | --- |
| `TowerInit` | Requires approval | Initialize a tower workspace in the current repository |
| `TowerStatus` | Requires approval | Show the tower dashboard |
| `TowerMission` | Requires approval | Read or update a tower mission |
| `TowerPlan` | Requires approval | Split the tower goal into missions |
| `TowerSpawn` | Requires approval | Spawn a tower worker or reviewer |
| `TowerReview` | Requires approval | Submit a review verdict for an assigned branch |
| `TowerMerge` | Requires approval | Merge a mission branch into the base branch |
| `TowerRebase` | Requires approval | Rebase a mission branch onto the base branch |
| `TowerComplete` | Requires approval | Complete the calling worker's mission |
| `TowerTeardown` | Requires approval | Tear down the tower workspace |
| `TowerInbox` | Requires approval | Read the tower inbox |
| `TowerSend` | Requires approval | Send an inbox message |
| `TowerFinding` | Requires approval | File a structured finding |

**`TowerInit`** initializes a tower multi-agent workspace in the current repository.

**`TowerStatus`** shows the tower dashboard: missions with status and owner, the agent roster, each unmerged mission's merge-gate state, your inbox message count, and the last activity log lines. Use it for human-facing status or deeper diagnosis rather than mechanically after every wake, since wakes already carry a message reference and a gate digest.

**`TowerMission`** reads or updates a tower mission.

**`TowerPlan`** splits the tower goal into missions. Each mission gets an id (`M1`, `M2`, …), a branch (`feat/<slug>`), and an isolated git worktree.

**`TowerSpawn`** spawns a tower worker or reviewer as a background subagent and registers it in the tower roster.

**`TowerReview`** submits a review verdict for a branch you were assigned to review via `TowerSpawn review_target`.

**`TowerMerge`** merges a tower mission branch into the base branch (`--no-ff`). **`TowerRebase`** rebases a mission branch onto the current base branch, inside the mission's own worktree.

**`TowerComplete`** completes the mission owned by the calling tower worker and persists its completion notification in one locked protocol flow. The tower and reviewers cannot use it, and the store refuses a roster agent's own `TowerComplete` while unread messages wait.

**`TowerTeardown`** tears down the tower workspace after all missions are merged or abandoned.

**`TowerInbox`** reads your tower inbox — messages addressed to you plus broadcasts, newest first. Only messages actually returned are acknowledged, and the output reports how many unread messages remain, so keep reading until it reaches zero. Set `include_read=true` to look back through acknowledged history.

**`TowerSend`** sends an inbox message to a roster agent by name, `tower` (the control tower), or `all` (broadcast).

**`TowerFinding`** files a structured finding (bug / improve / vuln / idea) into `.tower/comms/findings/` for the tower to route.

## SuperAgent

SuperAgent tools support a [SuperAgent mode](../guides/superagent.md) ticket. They register only while the `superagent` experimental flag is on, and only for the dedicated profiles: the router session sees the route, stop, and read tools, the worker session sees the report, reply, handback, and read tools, and the coordinator inside SuperAgent mode sees the dispatch, space, read, remember, accept, answer, stop-ticket, and mode-exit tools. The main agent of your own session never receives them.

| Tool | Profile | Description |
| --- | --- | --- |
| `SuperAgentRoute` | Router | Decide a candidate message — accept, attach it to an existing ticket, ignore, or unavailable — with one judgement per enabled rule and the direction of the request |
| `SuperAgentStop` | Router | Stop a live ticket and withdraw its mandate when a person asked to stop the work |
| `SuperAgentRead` | Router and worker | Read the bound ticket, or the policy, spaces, and open tickets when no ticket is bound |
| `SuperAgentDispatch` | Coordinator (SuperAgent mode) | Turn a person's request directly into a ticket, optionally assigning it to a workline with `space` |
| `SuperAgentSpace` | Coordinator (SuperAgent mode) | List, read, create or update spaces; read and write the durable context with a revision; the space `goal` and `context` are injected into its workers |
| `SuperAgentRemember` | Coordinator (SuperAgent mode) | Record a durable constraint or correction for the whole runtime, one ticket, one thread, or one space |
| `SuperAgentAccept` | Coordinator (SuperAgent mode) | Accept a ticket whose worker reported `ready`, recording the review reason and closing it as `completed`; a ticket without a ready report is refused |
| `SuperAgentAnswer` | Coordinator (SuperAgent mode) | Answer a ticket's pending question |
| `SuperAgentStopTicket` | Coordinator (SuperAgent mode) | Stop a ticket and withdraw its mandate |
| `SuperAgentModeExit` | Coordinator (SuperAgent mode) | Leave SuperAgent coordination mode and restore the main agent's normal tools |
| `SuperAgentReport` | Worker | Report `progress`, `waiting`, `ready`, `blocked`, `failed`, or `dropped`, with a summary and, for `blocked` and `failed`, one concrete question |
| `SuperAgentReply` | Worker | Send an acknowledgement, an answer, or a result back to the person on the ticket thread |
| `SuperAgentHandback` | Worker | Hand the ticket back with the reason it is outside the mandate |

`SuperAgentReport` never accepts a ticket id from the model: the ticket is bound to the worker session, so a report can only describe that ticket. `ready` completes the ticket by default; with `review_ready = true`, a ready ticket without a pull request waits in review until the coordinator accepts it with `SuperAgentAccept`. When the report names a pull request, the ticket follows that pull request until it is merged or closed, and acceptance is refused. `blocked` and `failed` raise an attention that waits for exactly one answer.

`SuperAgentDispatch` with `space` records the ticket under a workline; the space `goal` and `context` are injected into every worker assignment for that space, and `SuperAgentRemember` with `scope: "space"` records a constraint that applies only to that workline.

## Next steps

- [Agent & Sub-Agents](../customization/agents.md) — Scheduling mechanics and context isolation for the `Agent` tool
- [Hooks](../customization/hooks.md) — Trigger local scripts before and after tool calls
- [Slash Commands](./slash-commands.md) — Quick reference for TUI built-in control commands
- [Configuration files](../configuration/config-files.md#github) — Set the `[github]` token and base URL
