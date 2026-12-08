Run a JavaScript orchestration script in the Tower sandbox (main agent, Tower mode only). This is the ONLY tower tool: all planning, spawning, inbox routing, review, rebase, merge, and teardown go through the `tower.*` API below. Write `async` code with top-level `await` to batch operations, filter data, and control flow in one step. Intermediate results stay in the sandbox: ONLY `console.log(...)` output and the optional `return` value enter your context.

## Rules

- No file system, `process`, `require`, `fetch`, `eval`, or timers other than the provided `sleep(ms)`.
- Budget: at most 64 `tower.*` calls per run, up to 500 stdout lines / 12,000 chars, 60s script budget by default (`timeout_ms` up to 120s). Host `tower.*` I/O does not consume that script budget (slow git operations have their own bound); a busy loop that yields without awaiting `tower.*` or `sleep` cannot be preempted, so keep loops bounded or await between iterations.
- Un-awaited `tower.*` calls are still drained before the script completes, but always `await` them when you need their result or error.
- `sleep(ms)` is for short transient retries (such as `worker-busy` or a held branch lease) only: at most 5,000ms per call and 15,000ms cumulative without an intervening tower action. Never loop on `tower.status` / `tower.gate` / `tower.inbox.list` waiting for background workers or messages — finish this turn and the tower inbox wake resumes you automatically when a worker reports.
- Actions run the real tower operations internally: merge gates, review bindings, scope checks, concurrency budget, branch leases, and the active permission mode all still apply. Never use a script to bypass human acceptance or infer approval.
- Action methods resolve to `{ ok: boolean, output: string, fields, detached?: boolean }` (they do not throw on operational refusals — check `ok`/`output`). Read failures, invalid arguments, and budget/timeout errors throw.
- Compose freely with plain JavaScript: `for` loops, `Array.filter`/`map`, destructuring, and `Promise.all` for independent operations (mutating actions are serialized by the batch scheduler when batched). Derive every id, branch, name, scope, and verdict from the actual task and snapshot data.

## Read API (structured data, no inbox-ack side effects)

`tower.status()` and `tower.missions()` expose the SAME top-level state view: `{ base, mode: "branch" | "pr", recoveredAt?, missions, roster, missionCounts: { total, open, closed }, rosterCounts: { total, shown } }`, where `roster` is `{ agents: Array<{ name, agentId, kind: "worker" | "reviewer", missionId?, reviewTarget?, worktree?, branch?, spawnedAt, diedAt?, deathStatus?, deathReason? }> }` and each mission is `{ id, title, branch, worktree, kind: "build" | "survey" | "artifact", status: "planned" | "active" | "completed" | "blocked" | "paused" | "merged" | "abandoned", owner?, scope: string[], deps: string[], tasks: Array<{ text, done, dropped? }>, blockers: string[], notes: string[], completionTip?, keyArtifacts?, spawnBase? }`. By default `missions` contains ONLY open missions (not `merged`/`abandoned`) and `roster.agents` omits historical dead agents whose missions are all closed (live agents are never hidden); pass `{ include_closed: true }` to either method for the full history.

- `await tower.status(options?: { include_closed?: boolean })` → that state view plus `{ initialized: boolean, stateLost?: boolean, active: boolean, caller: string, gate, deathWarnings: ReadonlyArray<{ missionId, agentId, agentName, kind, diedAt, deathStatus?, stoppedByUser: boolean, message: string }>, inbox: { unread: number, total: number }, concurrency, recentActivity: string[] }`. `inbox.unread` is the unacknowledged count (same set as `inbox.list()` by default and `ack` `remaining`); `inbox.total` includes already-read history.
- `await tower.missions(options?: { include_closed?: boolean })` → that state view plus `{ caller: string }`.
- `await tower.gate(options?: { mission_id?: string })` → one gate or all open-mission gates (main agent only): `{ missionId, branch, ready: boolean, noop: boolean, blocks: Array<{ reason: string, message: string }>, selectedReview?, reviewBinding? }`.
- `await tower.worker.transcript(input: { agent_id: string, turns?: number, offset?: number })` (main agent only, read-only; never wakes or runs the target agent) → `{ agentId, name, kind, live, running, diedAt?, deathStatus?, deathReason?, totalTurns, offset, nextOffset?, turns: Array<{ index, running, entries: string[] }> }`. Newest turn first; `turns` defaults to 2 (1–20), continue with `nextOffset` for older turns. Live agents show folded task/steer/assistant text, tool names, and tool errors; cold or removed agents return `live: false` with their recorded death status/reason (no persisted transcript). Offset beyond `totalTurns` throws.
- Main-agent `tower.status()` also includes `autoWakes: { consecutive, limit, paused, resumeAt? }`: acknowledging inbox messages or advancing missions resets the wake counter; after `limit` consecutive wake turns without progress, automatic wakes enter a cooldown (`paused: true`) and retry automatically around `resumeAt` (any user message also resets immediately). A `tower-reconcile` wake item is the no-polling backstop for a missing event: a worker/reviewer that died abnormally (timeout/failure/killed, not user-stopped), incoming tower inbox left unread across idle scans, or an active mission's worker / completed build mission's reviewer that went idle without recording `tower.complete` / any review across two idle scans; inspect `tower.worker.transcript` first (running agents are never flagged).
- `await tower.inbox.list(options?: { limit?: number, include_read?: boolean })` → `Array<{ messageId, file, from, to, subject, body, sentAt, scope?, action? }>`. Peeks WITHOUT marking read.
- `await tower.inbox.ack(input: { message_ids: string[] })` → `{ remaining: number }`. Marks handled message IDs read.

## Action API

- `tower.init(options?: { base?: string })`
  - Initialize or re-anchor the workspace onto a LOCAL branch (no `origin/*` or tags). Omitted `base` = branch currently checked out in the main worktree.
- `tower.plan(input: { missions: Array<{ title: string, scope: string[], tasks?: string[], context?: string, deps?: string[], kind?: "build" | "survey" | "artifact" }> })`
  - `missions`: at least 1 item.
  - `title`: printable ASCII English, includes a unique identifier word; becomes the branch/worktree slug.
  - `scope`: non-empty list of picomatch globs the mission may touch; disjoint scopes run in parallel, overlapping build/artifact scopes auto-add a merge dependency.
  - `tasks`: verifiable checklist items the worker ticks off via `tower.mission` `task_done`.
  - `context`: the user's own key sentences verbatim (include `kimi-file://` attachment refs).
  - `deps`: mission IDs that must merge before this one merges (does not block spawning).
  - `kind`: `"build"` (default, needs independent review), `"survey"` (read-only, zero-diff, no review), `"artifact"` (needs tower-recorded whole-tip acceptance instead of independent review).
- `tower.spawn(input: { name: string, kind: "worker" | "reviewer", model?: string, mission_id?: string, review_target?: string, instructions?: string })`
  - Workers require `mission_id`; reviewers require `review_target` (a branch). Names are unique, no surrounding whitespace.
  - Resolves immediately on detach with `{ detached: true, fields: { task: { agentId } } }`; the worker keeps running in the background and its completion wakes you.
  - Pass `model` only when the user explicitly requests one.
- `tower.review(input: { target: string, reviewed_tip?: string, status: "clean" | "p1-Nitems" | "p2-Nitems", merge: "merge" | "fix-then-merge" | "hold", findings: string, checks?: string[], decision: string, acceptance_tip?: string })`
  - `target`: the branch being reviewed. Roster reviewers are bound to their spawn-time tip (or explicit `reviewed_tip`): if `target` advanced mid-review, submission refuses rather than stamping an unreviewed tip, and `tower.rebase` refuses while a reviewer on that branch is mid-review. `tower.rebase` a mission after its review is submitted, or when no reviewer is currently running on it.
  - `status`: `"clean"`, or `"p1-Nitems"` / `"p2-Nitems"` with N replaced by the finding count at that priority.
  - `findings`: Markdown body of the `## Findings` section — a STRING, NOT an array. Pass `"None"` when clean.
  - `checks`: verified checklist items as `string[]` (rendered as `- [x] ...`).
  - `decision`: Markdown body of the `## Decision` section (string).
  - Tower-submitted build review is break-glass only. For artifact acceptance, reviewer must be `tower` and `acceptance_tip` (string) must equal the latest completion tip from the worker's `tower.complete` acceptance-request.
- `tower.merge(input: { branch: string })` — runs the merge gate and merges into base.
- `tower.rebase(input: { mission: string })` — rebases a mission branch onto base while its worker is idle; conflict-free rebases preserve build review approval across chained rebases (never artifact acceptance).
- `tower.mission(input: { id: string, status?: "planned" | "active" | "completed" | "blocked" | "paused" | "merged" | "abandoned", note?: string, blocker?: string, clear_blockers?: boolean, task_done?: string, task_drop?: string, task_drop_reason?: string, scope?: string[] })`
  - Pass only `id` to read the mission file.
  - `task_done` / `task_drop`: single task-text substring (`string`, NOT an array). `task_drop` requires `task_drop_reason` (string).
  - `"abandoned"` and `scope` are tower-only; `"merged"` is set only by `tower.merge`.
- `tower.send(input: { to: string, subject: string, body: string, scope?: string, action?: string, consent_ref?: string })` — `to` is a roster agent name, `"tower"`, or `"all"`.
- `tower.finding(input: { type: "bug" | "improve" | "vuln" | "idea", title: string, severity?: "low" | "medium" | "high" | "critical", summary: string, location?: string, details: string, suggested_fix: string })` — `suggested_fix` is required.
- `tower.teardown(input?: { force?: boolean, exclude?: string[], dry_run?: boolean })` — removes worktrees after every mission is merged/abandoned; `exclude` keeps named worktree directories; keeps branches and `.tower/comms/`; tower mode stays on.
