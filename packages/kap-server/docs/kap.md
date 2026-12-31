# Kimi Agent Protocol (KAP) Runtime Guide

Served by the running Kimi Code local server at `GET /api/v1/kap.md` (KAP `1.0.0`; Kimi Code CLI >= `v2.7.0` / Kimi Code Desktop >= `v1.4.0`). For exact request bodies, query parameters, and response schemas of this server version, inspect `GET /openapi.json` (REST) and `GET /asyncapi.json` (WebSocket).

## 1. Local connection & schema discovery

All `/api/v1/*`, `/openapi.json`, and `/asyncapi.json` endpoints require `Authorization: Bearer <token>` (`GET /api/v1/healthz` is unauthenticated).

1. **Attach to a running Desktop app or `kimi web` server first** (so new or updated sessions appear live in the user's open Kimi Code window without manual refresh):
   - Read `KIMI_HOME="${KIMI_CODE_HOME:-$HOME/.kimi-code}"` and `TOKEN="$(tr -d '[:space:]' < "$KIMI_HOME/server.token")"`.
   - Sort `"$KIMI_HOME"/server/instances/*.json` with `product == "kimi-code-desktop"` first, then newest `started_at` (never iterate `*.json` in raw ULID filename order, which hits the oldest process first):
     ```sh
     jq -rs 'map(select((.port // 0) > 0)) | sort_by((if .product == "kimi-code-desktop" then 0 else 1 end), -(.started_at // 0)) | .[] | "\(.pid)\t\(.host)\t\(.port)"' "$KIMI_HOME"/server/instances/*.json
     ```
   - Verify `kill -0 "$pid"`, map `host` `"0.0.0.0"` to `"127.0.0.1"` (or `"::"` / `"::1"` to `"[::1]"`), and pick the first `http://<host>:<port>` where `GET /api/v1/kap.md` (`Authorization: Bearer ${TOKEN}`) returns HTTP `200`.
2. **Fallback -- start an on-demand subprocess**:
   - Spawn `kimi web --port 0 --json` in the background (`--json` implies `--no-open`, writes logs to `stderr`, and mints an in-memory bearer token for that process).
   - Parse line 1 of `stdout`:
     ```json
     {"origin":"http://127.0.0.1:54123","ws_url":"ws://127.0.0.1:54123/api/v1/ws","token":"...","kimi_agent_protocol_version":"1.0.0"}
     ```
   - Stop the background process (`SIGTERM`) once active turns have settled.
3. **Inspect detailed route parameters on demand**:
   - REST OpenAPI 3.0: `curl -sf -H "Authorization: Bearer ${TOKEN}" "${ORIGIN}/openapi.json" | jq '.paths["/api/v1/sessions/{session_id}:wait"]'`
   - WebSocket AsyncAPI 3.1: `curl -sf -H "Authorization: Bearer ${TOKEN}" "${ORIGIN}/asyncapi.json"`

---

## 2. Request conventions

- **JSON envelope**: JSON endpoints return `{ "code": 0, "msg": "success", "data": ..., "request_id": "..." }`. Check `code === 0` first (`40001` validation error with `details`, `40401` session/agent not found, `40404` interaction not found, `40901` session busy, `40902` interaction already ended, `40927` `prompt_id` conflict, `40931` session locked by another process, `40939` agent not closable, `40940` turn not continuable, `40941` primary directory of an implicit workspace cannot be changed, `41001`/`41002` interaction expired, `41307` request body over the route limit with `details.limit_bytes`; HTTP `401`/`403`/`429` indicate auth or rate-limit rejection).
- **Workspace placement when creating sessions (`workspace_id` vs `workspace_root`)**:
  - Keep new or follow-up sessions in the **current project/workspace** unless the user explicitly asks for a different directory -- do **not** switch `workspace_root` to `$HOME` just because a task inspects machine-wide paths.
  - On `POST /api/v1/sessions`, passing only `workspace_root` always routes to an `implicit` (`wd_*`) workspace and will **not** attach to a Desktop `managed` (`wm_*`) workspace. A `workspace_root` inside a git repository (a subdirectory or a linked worktree) joins the implicit workspace of the repository's main checkout, unless that directory already has its own implicit workspace with at least one session (archived ones count): such a workspace stays in use until it is deleted (for example in the desktop app), after which new sessions there join the repository's workspace. Take `workspace_id` from the response instead of deriving it from `workspace_root`. Resolve `workspace_id` first:
    1. **Inside a Kimi Code session** (`$KIMI_CODE_WORKSPACE_ID` and `$KIMI_CODE_SESSION_ID` are injected in `Bash` tool child processes): pass `{ "workspace_id": "$KIMI_CODE_WORKSPACE_ID" }`, together with `"workspace_root"` set to the `cwd` that `GET /api/v1/sessions/${KIMI_CODE_SESSION_ID}` reports for your session when it differs from `workspace_root`. Sessions of one workspace can run in different checkouts of its repository, and `workspace_id` alone starts the new session at the workspace root (usually the main checkout) even when yours runs in a linked worktree or a subdirectory.
    2. **From an external agent** (`$KIMI_CODE_WORKSPACE_ID` unset): query `GET /api/v1/workspaces` and match `data.items[]` whose `root` is your target directory (compare as described under **Local paths**; preferring `kind == "managed"` if multiple match); pass `{ "workspace_id": "<id>" }` when found, or `{ "workspace_root": "<target_dir>" }` only when no workspace exists for that directory yet.
  - A new session runs on the local machine in `workspace_root` when given, otherwise the workspace root when only `workspace_id` is given. A session started at the root follows it when the root changes; one started anywhere else stays in its own directory. With `workspace_id`, `workspace_root` must equal the workspace root or lie in the same git repository -- its main checkout, a linked worktree, or a subdirectory of either (`40001` otherwise; the rule is the same for `managed` and `implicit` workspaces):
    - When the workspace root is itself a subdirectory of a repository, `workspace_root` must be that subdirectory, or a directory inside it, in any checkout.
    - Additional directories, nested repositories and submodules do not count, nor does a repository whose main checkout is the home directory or above it. Outside a repository only the root itself is accepted.
    - Paths are compared after resolving symlinks, so a symlink inside the repository that points outside it is rejected, and a symlinked spelling of the workspace root is accepted.
  - A session reports the workspace root in `workspace_root`, and the directory it runs in in `cwd`.
- **Local paths**: The server reports directories on the local machine (workspace `root` and `additional_dirs`, a session's `workspace_root`, and a session's `cwd`) as absolute paths without a trailing separator (a drive or filesystem root keeps its own, such as `C:/` or `/`), and on Windows with forward slashes (`C:/Users/me/repo`). Requests may use either separator. Compare such paths as directories -- on Windows ignoring separator direction and letter case -- rather than as raw strings; in Git Bash on Windows, `cygpath -m "$PWD"` prints the current directory in this form.
- **Shell variable bracing (`zsh` / `bash`)**: Always brace variables before `:action` suffixes -- write `"${ORIGIN}/api/v1/sessions/${SID}:wait"`, not `"$SID:wait"` (`zsh` treats `:w`, `:a`, `:r`, `:c`, `:t` as modifiers).

---

## 3. Core HTTP workflows

### A. Bidirectional session handoff (`HandOff`) & spawning parallel sessions

- **Check session warnings**: `GET /api/v1/sessions/{session_id}/warnings` returns warnings with a `code`, `severity`, and readable `message`. For `additional-dirs-missing`, use `details.project_paths` and `details.session_paths` to display the skipped directories in the client's language.

- **Hand off TO Kimi Code (or fan out follow-up / background sessions)**: Attach to the live Desktop / `kimi web` server (§1.1) so sessions appear in real time, resolve `workspace_id` (§2) so they land in the active workspace, call `POST /api/v1/sessions` (`{ "workspace_id"?, "workspace_root"?, "title", "visibility"?, "hidden"?, "agent_config"?: ... }`), then submit a concise structured brief (Goal, Modified files, Constraints, Next steps) via `POST /api/v1/sessions/{session_id}/prompts` and return each `session_id` (plus `kimi -S <session_id>`) to the user. For unattended background subtasks that should stay out of the user's sidebar and unread badges while running, pass `"visibility": []` (or `"hidden": true`); sending prompts, activating skills, or calling `:fork` on an empty-visibility session keeps `visibility: []`. If running against an on-demand `kimi web --port 0 --json` subprocess, wait via `:wait` until it returns with `timed_out: false` and `session.activity !== "turn"` before stopping the subprocess so history persists cleanly.
- **Start in a separate git worktree (optional)**: add `"worktree": { "source_branch": "main", "include_local_changes"?: false, "use_remote"?: false }` to `POST /api/v1/sessions`. The session comes back at once at the workspace root with `worktree.setup.status === "running"` while the checkout is built in the background. Poll `GET /api/v1/sessions/{session_id}` (or watch its `session` `updated` events) until the status leaves `"running"`; `POST /api/v1/sessions/{session_id}/worktree:cancel` stops it. On `"ready"` the session's `cwd` is the new worktree. On `"failed"` or `"stopped"`, read `worktree.setup.failure` and call `.../worktree:retry` or `.../worktree:use_local` (continue in the original directory). `:fork` is refused while setup runs. While the status is `"running"`, `"failed"` or `"stopped"`, the server holds one prompt (`POST .../prompts`, answered with `status: "queued"`) or skill activation (answered with `held: true`) and sends it itself once the status becomes `"ready"` or `"local"`; a second one is refused with `40943`. The held item is shown as `worktree.held_prompt` until it is sent, and `POST .../prompts/{prompt_id}:abort` withdraws it; if sending fails, or the server restarted before it was known to be sent, it stays with `held_prompt.failure` until the next prompt. Do not send steers while setup holds prompts.
- **Pick up FROM Kimi Code**: Locate the session via `GET /api/v1/sessions?page_size=50&archived=false&sort=updated_at_desc` (add `query=<text>` to match title or last prompt, or an exact session id), read `GET /api/v1/sessions/{session_id}/agents/main/turns?page_size=10` (plus `GET .../interactions` if `pending_interaction !== "none"`), summarize progress and blockers, and either wait for the user's next instruction or continue (optionally branching first via `POST /api/v1/sessions/{session_id}:fork` `{ "turn_index"?: number, "title"?: "..." }`).

### B. Cross-workspace session organization

Omitting `workspace_id` on `GET /api/v1/sessions` queries across all workspaces on the machine:

- **List & paginate**: `GET /api/v1/sessions?page_size=100&archived=false&sort=updated_at_desc` (`page_size` <= `100`, or `fields=id,archived&page_size=10000`; pass `page_token` from `next_page_token`; use `?view=by_workspace` to group; pass `visibility=visible|hidden|all` or `include_hidden=true` to inspect empty-set `visibility: []` background sessions).
- **Rename vague titles**: Inspect `GET .../agents/main/turns?page_size=5`, then update via `POST /api/v1/sessions/{session_id}/profile` (`{ "title": "..." }`, omitting `metadata` unless replacing custom keys) or `POST /api/v1/sessions/{session_id}/title/generate`.
- **Batch archive / restore**: `POST /api/v1/sessions:archive` (or `:restore`) with `{ "ids": ["s1", "s2"] }` -- inspect `data.results` and `data.failed`.
- **Client visibility**: Each server filters `GET /sessions` (default `visibility=visible`), `GET /workspaces`, `POST /search` (unless `container.session_id` is set), and global WebSocket `session` / `workspace` events by its host view: a Desktop server (including Desktop Remote Control) requires `"desktop"` in `visibility`, and a CLI Web / CLI Remote Control server requires `"cli"` (so terminal CLI sessions stay listed there, while new VS Code / ACP sessions do not). Sessions created with `visibility: []` (or `hidden: true`) record the caller's true `client_kind` while remaining invisible to every client view (`GET /sessions?visibility=hidden` lists only `visibility: []` sessions, and `visibility=all` / `include_hidden=true` includes them alongside visible sessions); prompts, steers, skills, and default `:fork` on a `visibility: []` session never widen its `visibility`. Sessions and workspaces created through Web or Remote Control without explicit `visibility` carry `client_kind` `"cli/web"`, `"cli/rc"`, or `"desktop/rc"` and default to `visibility: ["desktop", "cli"]`. When proxying or fanning out to SSH hosts (`hosts=include`, `/hosts/{id}/proxy/*`), the calling server forwards its own host kind in `x-kimi-caller-client-kind` so remote hosts tag, filter, count, and prompt-widen for the upstream client. Direct access by ID (`GET /sessions/{id}`, turns, WebSocket `subscribe`) still works; submitting a main-agent prompt or steer from a Desktop host on a non-empty-visibility session adds `"desktop"` to that session's and its workspace's `visibility` (a CLI Web / RC host does not add `"desktop"`). A `deleted` event for a session hidden from the current host is sent only to WebSocket connections subscribed to that session, and a `deleted` event for a hidden workspace is not broadcast globally.
- **Import cross-client sessions**: `GET /api/v1/sessions:importable?target=desktop` lists non-empty-visibility sessions hidden from `target` that have a prompt (`last_prompt`), archived ones included, grouped by working directory: `client_kinds` (repeatable, default every importable kind, currently `"cli"`), `q` over title / directory / id or an exact `session_id`, `limit` <= `100` (default `50`), and `cursor` from `next_cursor` (restart from the first page on `40922`); it returns `{ total, groups: [{ key, cwd?, workspace_id, total, items }], next_cursor? }`. `POST /api/v1/sessions:import` with `{ "ids": ["s1", "s2"], "target": "desktop" }` adds `target` to each session's and its workspace's `visibility` -- inspect `data.results` and `data.failed`.

### C. Multi-turn Agent-to-Agent discussion & interactive turn loop

1. **Resolve model (when the user names a specific model)** & **create a session**:
   - Query `GET /api/v1/models` (`data.items[]` has `{ provider, model, display_name, support_efforts }`) to map a human model name to `"${provider}/${model}"` instead of guessing model IDs.
   - Create a session in the target workspace (§2) via `POST /api/v1/sessions` with `{ "workspace_id": "...", "workspace_root"?: "...", "title"?: "...", "agent_config"?: { "permission_mode": "manual" | "auto" | "yolo", "model"?: "${provider}/${model}", "thinking"?: "high", "plan_mode"?: false } }` (or only `"workspace_root"` when no workspace exists yet).
   - If the session was created with `worktree` (§3A), either wait until `worktree.setup.status` leaves `"running"` before step 2, or send one prompt now and let the server hold it until setup finishes.
2. **Submit a round prompt**: `POST /api/v1/sessions/{session_id}/prompts` with a unique `prompt_id` (`"round-1"`, `"round-2"`, ...) and `{ "content": [{ "type": "text", "text": "..." }] }`. Verify `code === 0` and `data.status` is `"running"` or `"queued"`.
3. **Wait for the next stopping point**: `POST /api/v1/sessions/{session_id}:wait` with `{ "timeout_ms": 15000 }` (`0..60000`, default `15000`; use `1000`-`3000` for periodic progress checks). Returns in `0 ms` if a pending interaction already exists, or if `main` has no turn in progress and no received prompt that has yet to start; otherwise blocks until `main` has finished its turn with no received prompt left to start, a pending `approval`/`question` appears, or `timeout_ms` elapses (`{ session, pending_interactions, timed_out }`). A prompt accepted by `PUT .../prompts/{prompt_id}` counts as unfinished work from its receipt on, even before its turn starts (for example while a `UserPromptSubmit` hook runs), so `:wait` right after the receipt does not return early. When it returns with `timed_out: false`, everything the session recorded so far is on disk: a server restarted after a crash at that point shows the same turns.
4. **Branch on the `:wait` result**. The session’s `pending_interaction` and the `pending_interactions` list describe the same snapshot. Another client can answer an interaction after that snapshot.
   - **`pending_interactions` non-empty** (also readable via `GET /api/v1/sessions/{session_id}/interactions`): reply via `POST /api/v1/sessions/{session_id}/interactions/{interaction_id}`:
     - `kind === "approval"`: `{ "kind": "approval", "decision": "approved" | "rejected" | "cancelled", "scope"?: "session", "feedback"?: "..." }`.
     - `kind === "question"`: inspect `request.questions` (`id` like `"q_0"`, `options[].id` like `"opt_0_0"` + `label`), then send `{ "kind": "question", "answers": { "q_0": { "kind": "single", "option_id": "opt_0_0" } } }` (or `"multi"`, `"other"`, `"multi_with_other"`, `"skipped"`, or `{ "kind": "question", "dismissed": true }`).
     - Loop back to `:wait`.
   - **`timed_out === true` (`session.activity === "turn"`)**: read live progress via `GET /api/v1/sessions/{session_id}/agents/main/turns?page_size=5` (flushes in-flight `reasoning`, `tool_call`, and `assistant_message` items on read).
     - On track -> loop back to `:wait`.
     - Needs mid-turn course correction (when `pending_interactions` is empty) -> `POST /api/v1/sessions/{session_id}/steer` (`{ "prompt_id": "steer-1", "content": [{ "type": "text", "text": "..." }] }`). `/steer` waits for the next safe injection point and may open a continuation `Turn`, so keep looping on `:wait` until `session.activity !== "turn"`.
     - Abort -> `POST /api/v1/sessions/{session_id}:cancel` (`{ "include_background": true }`), optionally followed by `:undo`.
   - **`pending_interactions` empty and `session.activity !== "turn"`**: round finished (`last_turn_outcome`: `"completed" | "interrupted" | "failed"`). Read Kimi Code's reply from `GET /api/v1/sessions/{session_id}/agents/main/turns?page_size=5`; for multi-round Agent-to-Agent discussions, evaluate the points raised and send the next round via `POST .../prompts` on the same `session_id` until convergence or the round cap.

```sh
TARGET_REQ=$(if [ -n "${KIMI_CODE_WORKSPACE_ID:-}" ]; then
  CWD=$(curl -sf "${ORIGIN}/api/v1/sessions/${KIMI_CODE_SESSION_ID}" -H "Authorization: Bearer ${TOKEN}" \
    | jq -r '.data.cwd // empty')
  jq -nc --arg wid "$KIMI_CODE_WORKSPACE_ID" --arg cwd "$CWD" \
    '{workspace_id:$wid,agent_config:{permission_mode:"manual"}} + (if $cwd == "" then {} else {workspace_root:$cwd} end)'
else
  WID=$(curl -sf "${ORIGIN}/api/v1/workspaces" -H "Authorization: Bearer ${TOKEN}" \
    | jq -r --arg root "$PWD" '[.data.items[] | select(.root == $root)] | sort_by(if .kind == "managed" then 0 else 1 end) | .[0].id // empty')
  if [ -n "$WID" ]; then
    jq -nc --arg wid "$WID" '{workspace_id:$wid,agent_config:{permission_mode:"manual"}}'
  else
    jq -nc --arg root "$PWD" '{workspace_root:$root,agent_config:{permission_mode:"manual"}}'
  fi
fi)

SID=$(curl -sf -X POST "${ORIGIN}/api/v1/sessions" \
  -H "Authorization: Bearer ${TOKEN}" -H "Content-Type: application/json" \
  -d "$TARGET_REQ" | jq -r '.data.id')

curl -sf -X POST "${ORIGIN}/api/v1/sessions/${SID}/prompts" \
  -H "Authorization: Bearer ${TOKEN}" -H "Content-Type: application/json" \
  -d '{"prompt_id":"round-1","content":[{"type":"text","text":"Review our migration plan and challenge weak assumptions."}]}' >/dev/null

while true; do
  WAIT_JSON=$(curl -sf -X POST "${ORIGIN}/api/v1/sessions/${SID}:wait" \
    -H "Authorization: Bearer ${TOKEN}" -H "Content-Type: application/json" \
    -d '{"timeout_ms":15000}')
  COUNT=$(printf '%s' "$WAIT_JSON" | jq '.data.pending_interactions | length')
  if [ "$COUNT" -gt 0 ]; then
    IID=$(printf '%s' "$WAIT_JSON" | jq -r '.data.pending_interactions[0].interaction_id')
    curl -sf -X POST "${ORIGIN}/api/v1/sessions/${SID}/interactions/${IID}" \
      -H "Authorization: Bearer ${TOKEN}" -H "Content-Type: application/json" \
      -d '{"kind":"approval","decision":"approved"}' >/dev/null
    continue
  fi
  [ "$(printf '%s' "$WAIT_JSON" | jq -r '.data.session.activity')" != "turn" ] && break
done

curl -sf "${ORIGIN}/api/v1/sessions/${SID}/agents/main/turns?page_size=5" \
  -H "Authorization: Bearer ${TOKEN}" | jq -r '.data.turns[-1].items[] | select(.type=="assistant_message") | .text'
```

---

## 4. Core shapes & endpoint directory

- **`Session`**: `{ id, workspace_id, workspace_root?, cwd, title, created_at, updated_at, archived, archived_at?, activity: "idle" | "turn" | "background", pending_interaction?: "none" | "approval" | "question", last_turn_outcome?: "completed" | "interrupted" | "failed", last_prompt?, metadata?, git?, client_kind?, visibility? }`. `workspace_root` is the project directory the session belongs to, and `cwd` is the local directory where the agent reads files and runs commands. `client_kind` (`"desktop" | "desktop/rc" | "cli" | "cli/web" | "cli/rc" | "vscode" | "acp"`) records the creating entry point, and `visibility` (`"desktop" | "cli" | "vscode" | "acp"`) lists the host views that list this session (omitted means visible to all clients).
- **`Turn`**: `{ turn_id, ordinal, turn_number?, prompt_ids?, kind: "agent" | "system", status: "running" | "ended", outcome?: "completed" | "interrupted" | "failed", continuation?: "turn" | "background" | "none", started_at, ended_at?, duration_ms?, usage?, steps: Step[], items: Item[] }` (0-based `ordinal`; pass `before_ordinal` to page backward). On an ended turn, `continuation` reports what follows: `"turn"` (another foreground turn is queued or pending), `"background"` (foreground work is drained but background tasks are still running), or `"none"` (all work is finished); it is omitted on running turns, turns ended while the loop is closing, and older records. A prompt that a `UserPromptSubmit` hook blocks shows up as an ended turn with no items, `outcome: "failed"`, `end_reason: "blocked"`, the hook's reason in `error.message`, and the blocked prompt ids in `prompt_ids`. It leaves `Session.last_turn_outcome` as it was.
- **`Item` union** (`type`): `user_message` (`{ prompt_ids, placement, text, ... }`), `assistant_message` (`{ text }`), `reasoning` (`{ text }`), `tool_call` (`{ name, stage?: "input" | "awaiting_approval" | "executing", input?, output?, error?, fields?, display?, interaction_id?, agent_refs? }`), `notification`, `system`. A `system` item with `kind: "compaction"` records a context compaction (`trigger: "manual" | "auto"`): `outcome: "completed"` means the context was compacted; `outcome: "failed"` means it failed and the context is unchanged, and its `error` (`{ code, message, status_code?, request_id? }`) gives the reason. A failed compaction stays in the turns, so it is still there after a reconnect even though the matching `notice` frames are not replayed. A compaction that a running turn was waiting on fails that turn instead, and that turn's `error` gives the reason.
- **Approval requests**: read `tool_name`, `action`, and `tool_input_display` to present the pending operation; optional `approval_detail` adds a review `{ outcome, risk?, reason }` on both WebSocket `interaction` frames and pending approvals returned by `/interactions` and `:wait`. The approval response schema is unchanged.
- **Attachments & skills**: Upload via `POST /api/v1/files` (`multipart/form-data` field `file`) and reference `id` in `/prompts` `content`; image attachments (`file`, `base64`, or server-local `path`) are stored losslessly and returned in prompt `content` as `{ type: "image", source: { kind: "session_media", file_id }, name? }` without an added compression-caption text part (fitting happens per delivery channel at request time). List/invoke skills via `GET /api/v1/sessions/{session_id}/skills` and `POST .../skills/{name}:activate`.

### WebSocket notices

`notice` frames are live warning or error events from an agent. They are not part of the turns and are not replayed on reconnect. On subscribe, the initial `turns` or `turns.failed` frame precedes turn, item, and notice frames.

`model.not_configured` reports that the main session's saved model alias is no longer configured; `title` contains the removed alias. History and read endpoints remain read-only, and the server does not rebind or clear the model. First-party UI may use this event to let the user choose another model through the existing model picker.

### Agent state

`agent` frames and the `agent` object returned by `POST /api/v1/sessions/{session_id}/profile` carry the same agent state. While the main agent's saved model is no longer configured, `model` is omitted and `missing_model` holds the removed alias. While `compacting` is `true`, `compacting_started_at` carries the ISO-8601 timestamp when the current compaction started (both on change frames and on the initial `subscribe` snapshot); it is omitted when no compaction is running and on older servers. When a manual compaction is scheduled behind the active turn, `pending_compaction` carries `{ prompt_id, instruction? }`; it clears when the compaction starts, is skipped, or is aborted. For a non-main agent, status `"ended"` means the agent was closed and unregistered from the session, whereas an agent that is still registered in the session but only unloaded from memory (such as by idle session reclaim) reports `"idle"` and existing subscriptions to it stay active.

`queue` frames mirror the subscribed agent's waiting prompt queue (`inputs: [{ prompt_id, user_message_id?, content?, skills?, client_metadata?, created_at, steer? }]`) on subscribe and on every change, replacing the client list. `steer` is present only on a prompt that was to be steered into the running turn and has a `UserPromptSubmit` hook to pass: `"checking"` while the hook runs, `"refused"` once the prompt was not let in and waits like any other queued prompt. Live updates also carry `canceled_prompt_ids` for prompts withdrawn since the previous frame, so other connected clients can drop optimistic entries; prompts that leave the queue to start a turn do not appear in `canceled_prompt_ids`. Manual compactions are not queue items: `:compact` holds scheduling at the end of the active turn, runs compaction while queued prompts wait, and then resumes the queue automatically.

`profile_revision` orders the agent's settings (`model`, `missing_model`, `thinking`, `permission_mode`, `plan_mode`, `swarm_mode`, `tower_mode`) across the HTTP response and the WebSocket frames, which can arrive in either order. Within one server process it increases whenever those settings change and stays the same otherwise. Apply settings from a state only when its `profile_revision` is not lower than the one already applied; take `status`, `compacting`, and the `*_available` flags from the latest state. Revisions are not persisted, so a restarted server whose clock was set back can issue lower values: when the WebSocket connection closes, forget the revisions already applied, and take the state that follows the next `subscribe` as the new baseline. Older servers omit `profile_revision`; apply their states in arrival order.

| Method & Path | Gate | Summary |
| --- | --- | --- |
| `GET /api/v1/healthz` / `GET /api/v1/meta` | `baseline` | Liveness probe (`{ ok: true }`) and server metadata / `product` / `capabilities` (including `prompt_submit_ack: true` when `PUT .../prompts/{prompt_id}` returns the immediate admission receipt below) / `home_dir` (the Kimi Code data directory) |
| `POST /api/v1/feedback` and its update and attachment endpoints | `feedback` | Submit global feedback or rate a reply. Older hosts omit this capability. |
| `GET /api/v1/kap.md` / `GET /openapi.json` / `GET /asyncapi.json` | `baseline` | Built-in runtime guide (`text/markdown`), REST OpenAPI 3.0 schema, and WS AsyncAPI 3.1 schema |
| `GET /api/v1/workspaces` | `baseline` | List workspaces (`{ items: [{ id, root, name, kind: "managed" \| "implicit" }] }`) |
| `GET /api/v1/models` | `baseline` | List available models (`{ items: [{ provider, model, display_name?, support_efforts? }] }`) |
| `POST /api/v1/sessions` | `baseline` | Create a session (`workspace_id` and / or `workspace_root`, `title?`, `visibility?` / `hidden?`, `metadata?`, `agent_config?`) |
| `GET /api/v1/sessions` / `GET /api/v1/sessions/{session_id}` | `baseline` | List sessions across workspaces (`flat` or `by_workspace`, `visibility=visible\|hidden\|all` or `include_hidden=true`, filters incl. `query` over title / last prompt / exact id, pagination) or get one session |
| `POST /api/v1/sessions/{session_id}:wait` | `session_wait` | Wait until `main` has no turn in progress and no received prompt left to start, a pending interaction appears, or `timeout_ms` (`0..60000`, default `15000`) |
| `POST /api/v1/sessions/{session_id}:cancel` | `baseline` | Cancel active turn (`agent_id?`, `include_background?`) |
| `POST /api/v1/sessions/{session_id}:continue` | `session_continue` | Continue after an interrupted, non-blocked failed, or crash-settled latest turn (`40940` if not continuable) |
| `POST /api/v1/sessions/{session_id}:predict-prompt` / `:cancel-prompt-prediction` | `experimental` | Await or cancel the shared next-prompt prediction for the session's current turn (`prediction_id`, optional `expected_turn_id`, optional `reason`) |
| `POST /api/v1/sessions/{session_id}:fork` / `:undo` / `:compact` / `:btw` | `baseline` | Branch session (`turn_index?`, `visibility?`), undo from `turn_id`, compact context (`{ instruction?, prompt_id? }` -> `{ accepted_as: "compact" \| "queue", prompt_id }`; busy sessions schedule compaction right after the active turn), or spawn read-only side-chat (`{ agent_id }`) |
| `POST /api/v1/sessions/{session_id}/agents/{agent_id}:close` | `agent_close` | Close and remove a `btw` side-chat agent (`40939` if not closable) |
| `POST /api/v1/sessions/{session_id}:archive` / `:restore` / `:delete` / `:reload` / `:takeover` | `baseline` | Single-session lifecycle actions (plus batch `POST /api/v1/sessions:archive` & `:restore` by `ids`) |

`:takeover` performs a negotiated handoff instead of evicting a live lock: optional body `{ mode?: 'graceful' | 'kill_background' | 'cancel' }` (default `graceful`; `kill_background` only also stops running background tasks after checking that no foreground turn, compaction, or pending interaction blocks), answering `{ taken_over, status, reason?, background_tasks?, holder? }` where `status` is `accepted`, `already_writable`, `declined`, `timeout`, or `cancelled`. `GET /api/v1/sessions/{session_id}` and `GET /api/v1/sessions` items expose optional `session_access?: { writable, holder? }`; holders expose only `{ pid, hostname, client_identity, client_display_name?, started_at }` (never lock tokens). Real-time handoff read-only notifications broadcast globally as `event.session.access_changed` (`{ type, session_id, writable, reason?, holder?, event_created_at }`).
| `POST /api/v1/sessions/{session_id}/profile` & `/title/generate` | `baseline` | Update `title`, `metadata`, or `agent_config`, or generate a session title |
| `GET /api/v1/sessions/{session_id}/agents/{agent_id}/turns` | `baseline` | Read turns (`before_ordinal?`, `page_size` <= 200; flushes live streaming items on read) |
| `GET` / `POST /api/v1/sessions/{session_id}/prompts` & `PUT .../prompts/{prompt_id}` | `baseline` | Read active/queued prompts or submit a prompt (`content`, `skills?`, `delivery?: "queue" \| "steer"`); submission bodies are limited to 8 MiB. Prefer `PUT` with a 1-128 char `[A-Za-z0-9_-]` path `prompt_id`: on a fresh session whose main agent is still starting up (for example waiting for MCP servers within the startup wait budget), `PUT` waits for that startup barrier before admitting the prompt; until admission the prompt does not appear in `queue` frames or `GET .../prompts`. When `meta.capabilities.prompt_submit_ack` is `true`, it answers as soon as the prompt is admitted to the agent (or accepted as a skill/steer submission, before hooks finish) with `{ prompt_id, user_message_id, content, created_at, metadata?, submitted: true, accepted_as: "turn" \| "steer" \| "queue" }` and `status: "queued"` only when queued. When a `UserPromptSubmit` hook is configured, a prompt steered into a running turn is accepted as `"queue"` and stays queued until the hook answers: an allowed prompt is then steered in, and a blocked one is refused once the running turn ends. It never includes `turn_id` or a `"running"`/`"blocked"` status: observe `turn_id` from WebSocket `turn` frames or `GET .../turns` once the turn starts, and use `:wait` to await completion. Same-body retries on the same `prompt_id` replay the original response (`40927` on a body conflict). `POST` is deprecated and returns the legacy `PromptItem` (`status: "running" \| "queued" \| "blocked" \| "failed"`, without `accepted_as` or `turn_id`; waits until the turn starts model execution or a steer is accepted for `"running"`, `"queued"` when queued or held, and `"blocked"`/`"failed"` if a hook blocks or fails it before execution). The setting fields on a prompt are deprecated: change settings with `agent_config` on `POST /api/v1/sessions/{session_id}/profile`. `model`, `thinking`, `permission_mode`, and `swarm_mode` still update the session when the prompt is submitted; `plan_mode`, `goal_objective`, and `goal_control` are ignored |
| `POST /api/v1/sessions/{session_id}/agents/{agent_id}/queue/{prompt_id}:move` / `:abort` | `baseline` | Reorder a waiting prompt before `before_prompt_id` (or to the tail when omitted), or withdraw a waiting prompt (`40402` if it already left the queue) |
| `POST /api/v1/sessions/{session_id}/steer` & `/prompts:steer` & `/prompts/{prompt_id}:abort` | `baseline` | `POST /steer` steers mid-turn into a running turn (or submits when idle; body limited to 8 MiB) and returns the legacy `PromptItem` without `accepted_as` / `turn_id`; `/prompts:steer` promotes queued prompts to steers; `:abort` aborts a prompt or scheduled/running manual compaction by `prompt_id`. An abort of a `POST`/`PUT` submission with that `prompt_id` that the server is still preparing answers `{ aborted: true }` at once; the server then retracts the prompt as it hands it to the agent, before any `UserPromptSubmit` hook or model request. It still answers `40402` while a `skills/{name}:activate` request with that `prompt_id` is being prepared, when the abort reaches the server before the submission, and when no prompt or manual compaction with that `prompt_id` is being submitted, scheduled, queued, held, or running |
| `GET /api/v1/sessions/{session_id}/interactions` | `interactions_list` | List pending `approval` and `question` interactions (`{ items }`) |
| `POST /api/v1/sessions/{session_id}/interactions/{interaction_id}` | `baseline` | Answer a pending `approval` or `question` interaction |
| `GET /api/v1/sessions/{session_id}/skills` & `POST .../skills/{name}:activate` | `baseline` | List or invoke session skills (`:activate` body limited to 8 MiB). Non-held `activate` answers `{ activated: true, skill_name, prompt_id }` once admitted (without waiting for turn completion); during worktree setup it can answer `held: true` instead. |
| `GET /api/v1/sessions/{session_id}/file-history/changes` & `/content` | `baseline` | Inspect per-turn file diffs and snapshots |
| `POST /api/v1/files` & `GET` / `DELETE /api/v1/files/{file_id}` | `file_upload` | Upload, download, or delete prompt attachments |
| `POST /api/v1/shutdown` | `baseline` | Gracefully stop a loopback server |
