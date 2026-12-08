Run a JavaScript script in the Tower worker sandbox. This is the ONLY tower protocol tool: use `tower.*` inside it for inbox, mission updates, findings, messages, reviews, and completion — never create or edit files under `.tower/comms/` by hand. Top-level `await` is supported. ONLY `console.log(...)` output and the optional `return` value enter your context, so batch protocol reads/writes and print a compact summary.

## Rules

- No file system, `process`, `require`, `fetch`, `eval`, or timers other than `sleep(ms)`. Budget: 64 `tower.*` calls per run, 60s default (`timeout_ms` up to 120s).
- Actions resolve to `{ ok: boolean, output: string, fields }` (check `ok`/`output` instead of catching operational refusals). Read failures and invalid arguments throw.
- Un-awaited `tower.*` calls are drained before the script completes; still `await` them whenever you need their result or error. Derive mission ids, task texts, and verdicts from your actual assignment and snapshot data.
- `sleep(ms)` is for short transient retries only (at most 5,000ms per call, 15,000ms cumulative without an intervening tower action). Never poll in a loop waiting for other agents or messages. While you are mid-turn, new inbox messages are steered into your next step; after your turn ends you stay idle until the tower resumes you — if progress is blocked, `tower.send` (such as a `clarify-request` to `"tower"`) or record a blocker rather than calling `tower.complete` early.

## Read API (no inbox-ack side effects)

`tower.status()` and `tower.missions()` expose the SAME top-level state view: `{ base, mode: "branch" | "pr", recoveredAt?, missions, roster, missionCounts: { total, open, closed }, rosterCounts: { total, shown } }`, where `roster` is `{ agents: Array<{ name, agentId, kind: "worker" | "reviewer", missionId?, reviewTarget?, worktree?, branch?, spawnedAt, diedAt?, deathStatus?, deathReason? }> }` and each mission is `{ id, title, branch, worktree, kind: "build" | "survey" | "artifact", status: "planned" | "active" | "completed" | "blocked" | "paused" | "merged" | "abandoned", owner?, scope: string[], deps: string[], tasks: Array<{ text, done, dropped? }>, blockers: string[], notes: string[], completionTip?, keyArtifacts?, spawnBase? }`. By default `missions` contains ONLY open missions and `roster.agents` omits dead agents of closed missions (live agents are never hidden); pass `{ include_closed: true }` to either method for full history.

- `await tower.status(options?: { include_closed?: boolean })` → that state view plus `{ initialized: boolean, stateLost?: boolean, active: boolean, caller: string, gate, deathWarnings: ReadonlyArray<{ missionId, agentId, agentName, kind, diedAt, deathStatus?, stoppedByUser: boolean, message: string }>, inbox: { unread: number, total: number }, concurrency, recentActivity: string[] }`. `inbox.unread` is the unacknowledged count (same set as `inbox.list()` by default and `ack` `remaining`); `inbox.total` includes already-read history.
- `await tower.missions(options?: { include_closed?: boolean })` → that state view plus `{ caller: string }`.
- `await tower.inbox.list(options?: { limit?: number, include_read?: boolean })` → unread messages (or history) WITHOUT marking read: `Array<{ messageId, file, from, to, subject, body, sentAt, scope?, action? }>`.
- `await tower.inbox.ack(input: { message_ids: string[] })` → `{ remaining: number }`. Marks handled messages read.

## Action API

- `tower.mission(input: { id: string, status?: "planned" | "active" | "completed" | "blocked" | "paused" | "merged" | "abandoned", note?: string, blocker?: string, clear_blockers?: boolean, task_done?: string, task_drop?: string, task_drop_reason?: string })`
  - Pass only `id` to read the mission file. Workers may update ONLY their own mission; `"merged"`, `"abandoned"`, and `scope` are tower-only.
  - `task_done` / `task_drop`: single task-text substring (`string`, NOT an array). `task_drop` requires `task_drop_reason` (string).
- `tower.send(input: { to: string, subject: string, body: string, scope?: string, action?: string, consent_ref?: string })` — `to` is `"tower"`, `"all"`, or a roster agent name. Escalate blockers/ambiguity to `"tower"` (`subject: "clarify-request"`); never ask the human directly.
- `tower.finding(input: { type: "bug" | "improve" | "vuln" | "idea", title: string, severity?: "low" | "medium" | "high" | "critical", summary: string, location?: string, details: string, suggested_fix: string })` — file out-of-scope discoveries instead of fixing them; `suggested_fix` is required.
- `tower.review(input: { target: string, reviewed_tip?: string, status: "clean" | "p1-Nitems" | "p2-Nitems", merge: "merge" | "fix-then-merge" | "hold", findings: string, checks?: string[], decision: string })`
  - `reviewed_tip`: the exact `git rev-parse target` SHA you audited. Omitting it binds to your spawn tip; submission is refused if `target` has moved past that tip without being audited.
  - Reviewers only; stores notifications automatically (no manual `tower.send`). Refuses `"clean"` while any of your background tasks are still running — wait for every verification process you launched to finish and confirm its exit result first.
  - `findings`: Markdown body of the `## Findings` section — a STRING, NOT an array. Pass `"None"` when clean.
  - `checks`: verified checklist items as `string[]` (rendered as `- [x] ...`).
  - `decision`: Markdown body of the `## Decision` section (string).
- `tower.complete(input: { report: string, key_artifacts?: string[] })` — workers only; `report` must be non-empty; refuses while unread inbox messages remain. `key_artifacts` (committed repo-relative file paths) is required for artifact missions.
