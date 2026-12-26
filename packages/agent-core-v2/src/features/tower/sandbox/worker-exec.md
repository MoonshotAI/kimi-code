Run an async JavaScript script in the Tower worker sandbox (`tower.*` is the only protocol API — never edit `.tower/comms/` by hand). Top-level `await` is supported; only `console.log(...)` output and the optional `return` value enter your context — batch calls and print a compact summary.

## Rules

- No fs, `process`, `require`, `fetch`, `eval`, or timers other than `sleep(ms)`. Budget: 64 `tower.*` calls, 60s (`timeout_ms` up to 120s). Output over 12,000 chars (or 500 lines) is truncated inline and saved to a file (use Read/Grep on the reported path).
- Actions resolve to `{ ok: boolean, output: string, fields }` (operational refusals set `ok: false`, not throw); read failures and invalid arguments throw. Always `await` results you use, and derive ids and task texts from actual mission data.
- `sleep(ms)` is only for short transient retries (max 5,000ms per call, 15,000ms cumulative between tower actions); never poll for other agents or messages. Inbox messages are steered into your running turn; after your turn ends you stay idle until resumed. If blocked, `tower.send` a `clarify-request` to `"tower"` or record a blocker rather than calling `tower.complete` early.

## Read API (no inbox-ack side effects)

- `await tower.status(options?: { include_closed?: boolean })` → `{ base, mode, recoveredAt?, missions, roster: { agents }, missionCounts, rosterCounts, initialized, stateLost?, active, caller, gate, deathWarnings, inbox: { unread, total }, concurrency, recentActivity }`. Open missions only by default; `{ include_closed: true }` includes closed missions and historical dead agents.
- `await tower.missions(options?: { include_closed?: boolean })` → `{ base, mode, recoveredAt?, missions, roster, missionCounts, rosterCounts, caller }`.
- `await tower.inbox.list(options?: { limit?: number, include_read?: boolean })` → `Array<{ messageId, file, from, to, subject, body, sentAt, scope?, action? }>`. Unread by default; peeks without marking read.
- `await tower.inbox.ack(input: { message_ids: string[] })` → `{ remaining: number }`.
- `await tower.handover.notes()` → `{ path: ".tower/HANDOVER-NOTES.md", notes: string }` — field notes from other workers/reviewers across worktrees (advice, not orders).

## Action API

- `tower.mission(input: { id: string, status?: "planned" | "active" | "completed" | "blocked" | "paused" | "merged" | "abandoned", note?: string, blocker?: string, clear_blockers?: boolean, task_done?: string, task_drop?: string, task_drop_reason?: string })`
  - Pass only `id` to read the mission file. Workers may update ONLY their own mission; `"merged"`, `"abandoned"`, and `scope` are tower-only.
  - `task_done` / `task_drop`: single task-text substring (`string`, NOT an array); `task_drop` requires `task_drop_reason`.
- `tower.send(input: { to: string, subject: string, body: string, scope?: string, action?: string, consent_ref?: string })` — `to` is `"tower"`, `"all"`, or a roster agent name. Escalate blockers/ambiguity to `"tower"` (`subject: "clarify-request"`); never ask the human directly.
- `tower.finding(input: { type: "bug" | "improve" | "vuln" | "idea", title: string, severity?: "low" | "medium" | "high" | "critical", summary: string, location?: string, details: string, suggested_fix: string })` — file out-of-scope discoveries instead of fixing them; `suggested_fix` is required.
- `tower.review(input: { target: string, reviewed_tip?: string, status: "clean" | "p1-Nitems" | "p2-Nitems", merge: "merge" | "fix-then-merge" | "hold", findings: string, checks?: string[], decision: string })`
  - Reviewers only; notifications are stored automatically (no manual `tower.send`).
  - `reviewed_tip`: the exact `git rev-parse target` SHA you audited; omitting it binds to your spawn tip and refuses if `target` moved unaudited.
  - Refuses `"clean"` while any of your background tasks are still running — wait for every verification process you launched and confirm its exit result first.
  - `findings`: Markdown body of `## Findings` — a STRING, NOT an array (`"None"` when clean). `checks`: verified items rendered as `- [x] ...`. `decision`: Markdown body of `## Decision`.
- `tower.complete(input: { report: string, key_artifacts?: string[] })` — workers only; `report` must be non-empty; refuses while unread inbox messages remain. `key_artifacts` (committed repo-relative file paths) is required for artifact missions.
- `tower.handover.note(input: { kind: "dead-end" | "declined" | "evidence", text: string })` — workers/reviewers ONLY, active handover only; returns `{ ok, output, fields }`. Record a field note for later rounds and other workers into shared `.tower/HANDOVER-NOTES.md` (main agent cannot write it). Use `dead-end` for an approach you actually tried that failed (name the command and real error/symptom), `declined` for a direction proven not worth pursuing and why, or `evidence` for a non-obvious verified fact that saves others from repeating work. `text` 10–2,000 chars with concrete evidence; read `tower.handover.notes()` first and do not repeat an existing note. Exact duplicates are skipped; file cap 128KB.
- During handover, remote side effects (`git push` non-dry-run, `gh` writes, package `publish`) are code-blocked into `.tower/HANDOVER-DEFERRED.md` for the human unless the charter explicitly authorized them; keep commits local in your worktree and never work around the hold.
