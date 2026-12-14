Run an async JavaScript script in the Tower sandbox (main agent only). All tower operations go through `tower.*` below; top-level `await` is supported. Only `console.log(...)` output and the optional `return` value enter your context — batch calls and print distilled results.

## Rules

- No fs, `process`, `require`, `fetch`, `eval`, or timers other than `sleep(ms)`. Budget: 64 `tower.*` calls, 500 stdout lines / 12,000 chars, 60s script time (`timeout_ms` up to 120s; host `tower.*` I/O time is not charged to this budget); keep loops bounded or `await` between iterations.
- Actions resolve to `{ ok: boolean, output: string, fields, detached?: boolean }` (operational refusals set `ok: false`, not throw); read failures, invalid arguments, and budget/timeout errors throw.
- Always `await` results you use; `Promise.all` runs independent calls concurrently while mutating actions in the same batch are serialized. Derive ids, branches, scopes, and verdicts from actual snapshot data.
- `sleep(ms)` is only for short transient retries such as `worker-busy` or a branch lease (max 5,000ms per call, 15,000ms cumulative between tower actions). Never poll `status`/`gate`/`inbox.list` for workers or messages — end your turn; inbox, abnormal-death, and missing-completion wakes resume you automatically.
- All protocol gates and human-approval rules still apply; never use a script to bypass or infer acceptance.

## Read API (no inbox-ack side effects)

State view shared by `tower.status()` and `tower.missions()`: `{ base, mode: "branch" | "pr", recoveredAt?, missions: Mission[], roster: { agents: RosterAgent[] }, missionCounts: { total, open, closed }, rosterCounts: { total, shown } }`, where `Mission` is `{ id, title, branch, worktree, kind: "build" | "survey" | "artifact", status: "planned" | "active" | "completed" | "blocked" | "paused" | "merged" | "abandoned", owner?, scope: string[], deps: string[], tasks: Array<{ text, done, dropped? }>, blockers, notes, completionTip?, keyArtifacts? }` and `RosterAgent` is `{ name, agentId, kind: "worker" | "reviewer", missionId?, reviewTarget?, branch?, spawnedAt, diedAt?, deathStatus?, deathReason? }`. Open missions only by default (dead agents of closed missions hidden); pass `{ include_closed: true }` for full history.

- `await tower.status(options?: { include_closed?: boolean })` → state view + `{ initialized, stateLost?, active, caller, gate, deathWarnings: Array<{ missionId, agentId, agentName, kind, diedAt, deathStatus?, stoppedByUser, message }>, inbox: { unread, total }, concurrency, recentActivity: string[], autoWakes: { consecutive, limit, paused, pauseReason?: "no_progress" | "overloaded" | "quota_exhausted", resumeAt? } }`. `inbox.unread` matches `inbox.list()` and `ack` `remaining`. Acking inbox or advancing missions resets `autoWakes`; if `paused` with `resumeAt`, wakes retry around `resumeAt` or on any user message (`"overloaded"` always auto-retries after provider transient failures); if `pauseReason` is `"quota_exhausted"` without `resumeAt` (`tower.resume_after_quota = false`), automatic wakes stay paused until a user message. `tower-reconcile` wakes are automatic backstops for unread inbox, abnormal deaths, or agents idle without completing.
- `await tower.missions(options?: { include_closed?: boolean })` → state view + `{ caller }`.
- `await tower.gate(options?: { mission_id?: string })` → one or all open-mission gates: `{ missionId, branch, ready, noop, blocks: Array<{ reason, message }>, selectedReview?, reviewBinding? }`.
- `await tower.worker.transcript(input: { agent_id: string, turns?: number, offset?: number })` → `{ agentId, name, kind, live, running, diedAt?, deathStatus?, deathReason?, totalTurns, offset, nextOffset?, turns: Array<{ index, running, entries: string[] }> }`. Read-only, never wakes the agent; newest turn first (`turns` default 2, 1–20; page older turns with `nextOffset`). Cold/removed agents return `live: false` with death info only; `offset` past `totalTurns` throws.
- `await tower.inbox.list(options?: { limit?: number, include_read?: boolean })` → `Array<{ messageId, file, from, to, subject, body, sentAt, scope?, action? }>`. Unread by default; peeks without marking read.
- `await tower.inbox.ack(input: { message_ids: string[] })` → `{ remaining: number }`.

## Action API

- `tower.init(options?: { base?: string })` — initialize or re-anchor onto a LOCAL branch (no `origin/*` or tags); defaults to the main worktree's checked-out branch.
- `tower.plan(input: { missions: Array<{ title: string, scope: string[], tasks?: string[], context?: string, deps?: string[], kind?: "build" | "survey" | "artifact" }> })`
  - `missions` (≥1): `title` printable ASCII English with a unique identifier word (becomes the branch/worktree slug); `scope` non-empty picomatch globs (disjoint scopes parallelize; overlapping build/artifact scopes auto-add a merge dependency).
  - `tasks`: verifiable checklist items; `context`: the user's key sentences verbatim, including `kimi-file://` attachment refs; `deps`: mission IDs that must merge first (does not block spawning).
  - `kind`: `"build"` (default, independent review), `"survey"` (read-only, zero-diff, no review), `"artifact"` (tower-recorded whole-tip acceptance).
- `tower.spawn(input: { name: string, kind: "worker" | "reviewer", model?: string, mission_id?: string, review_target?: string, instructions?: string })`
  - Workers require `mission_id`; reviewers require `review_target` (branch). Names are unique, no surrounding whitespace. Resolves on detach with `{ detached: true, fields: { task: { agentId } } }`; completion wakes you. Pass `model` only when the user explicitly requests one.
- `tower.review(input: { target: string, reviewed_tip?: string, status: "clean" | "p1-Nitems" | "p2-Nitems", merge: "merge" | "fix-then-merge" | "hold", findings: string, checks?: string[], decision: string, acceptance_tip?: string })`
  - `status`: `"clean"`, or `"p1-Nitems"` / `"p2-Nitems"` with `N` = finding count at that priority. `findings`: Markdown body of `## Findings` — a STRING, NOT an array (`"None"` when clean). `checks`: verified items rendered as `- [x] ...`. `decision`: Markdown body of `## Decision`.
  - Artifact acceptance requires `acceptance_tip` equal to the worker's latest completion tip. Tower-submitted build review is break-glass only. Reviews are bound to `reviewed_tip` (or the reviewer's spawn tip) and refused if `target` moved; `tower.rebase` refuses while a reviewer on that branch is mid-review.
- `tower.merge(input: { branch: string })` — runs the merge gate and merges into base.
- `tower.rebase(input: { mission: string })` — rebases onto base while the worker is idle; conflict-free rebases preserve build review approval (never artifact acceptance).
- `tower.mission(input: { id: string, status?: "planned" | "active" | "completed" | "blocked" | "paused" | "merged" | "abandoned", note?: string, blocker?: string, clear_blockers?: boolean, task_done?: string, task_drop?: string, task_drop_reason?: string, scope?: string[] })`
  - Pass only `id` to read the mission file. `task_done` / `task_drop`: single task-text substring (`string`, NOT an array); `task_drop` requires `task_drop_reason`. `"merged"` is set only by `tower.merge`.
- `tower.send(input: { to: string, subject: string, body: string, scope?: string, action?: string, consent_ref?: string })` — `to` is a roster agent name, `"tower"`, or `"all"`.
- `tower.finding(input: { type: "bug" | "improve" | "vuln" | "idea", title: string, severity?: "low" | "medium" | "high" | "critical", summary: string, location?: string, details: string, suggested_fix: string })` — `suggested_fix` is required.
- `tower.teardown(input?: { force?: boolean, exclude?: string[], dry_run?: boolean })` — removes worktrees once every mission is merged/abandoned; `exclude` keeps named worktrees; keeps branches and `.tower/comms/`; tower mode stays on.
