# Super Agent 模式 — Tasks

Each task is independently verifiable. Run the narrowest test first; escalate only when the change crosses packages or shared contracts.

## Phase 0 — Spec + domain core

### T0.1 Spec documents

- Write `requirements.md`, `design.md`, `tasks.md`.
- Acceptance: files exist; requirements name users, boundaries, non-goals; design names concrete modules; tasks carry acceptance criteria.

### T0.2 Domain model

- `features/superAgent/core/model.ts`: Source, Trigger, Thread, Policy, Eval, Mandate, Ticket, Assignment, Subscription, Input, Report, Attention, Effect.
- Acceptance: types compile; no I/O imports; unit test constructs a complete ticket.

### T0.3 Gate and admission

- `core/policy.ts`: `gate`, `admissionOf`, `revalidate`, `policyVersion`.
- Acceptance: table-driven tests for explicit/inferred/ignore; allowlist; admission cells; bot list; follow-up; off/observe/auto.

### T0.4 Assessment outcome

- `core/assessment.ts`: validate every enabled rule exactly once; accept requires settled direction + matching rule + intent evidence; inferred outside auto records `wouldAccept`.
- Acceptance: missing/extra rule judgement throws; inferred+observe returns ignore with wouldAccept; explicit+observe accepts.

### T0.5 Ticket stage

- `core/stage.ts`: `ticketStage`, `canRetry`.
- Acceptance: tests cover ended, delivery failure, attention, review, blocked, failed, queued, idle, working.

## Phase 1 — Store + local inbox + router/worker skeleton

### T1.1 SuperAgentStore

- `store/`: state.json + events.jsonl + lock; atomic write; replay; torn tail; schema version.
- Acceptance: temp-dir tests for round-trip, crash replay, torn tail, lock contention, Windows rename.

### T1.2 SuperAgentEngine

- `engine/`: intake, eval, accept, ticket lifecycle, assignment report, attention, worker slots.
- Acceptance: fake session/loop test drives accept → launch → report ready → done; stop withdraws mandate; policy change only notifies affected tickets.

### T1.3 Local inbox source

- `sources/localInbox.ts`: poll `inbox/*.json`; move processed files.
- Acceptance: duplicate file not re-created; cursor advances; malformed file becomes a health error, not a crash.

### T1.4 SessionHost and worktree

- `execution/sessionHost.ts`, `worktree.ts`: create/resume router and worker sessions; `git worktree add`.
- Acceptance: fake `ISessionManager` test covers create, resume, busy queue, worktree failure → ticket failed + attention.

### T1.5 Router/worker drivers

- `execution/routerDriver.ts`, `workerDriver.ts`: candidate/assignment/input injection; busy queue; turn failure retry.
- Acceptance: fake loop test covers candidate → route; assignment → report; busy queue; 3 failures → unavailable.

### T1.6 Tools and profiles

- `tools/`: `SuperAgentRoute`, `SuperAgentReport`, `SuperAgentReply`, `SuperAgentHandback`, `SuperAgentRead`.
- `profiles/`: `superagent-router`, `superagent-worker`.
- Acceptance: `toolWiring.test.ts` passes; each tool is profile-gated or has `when`; report rejects a model-supplied ticketId.

### T1.7 TUI `/superagent` status/panel

- `apps/kimi-code/src/tui/commands/superagent.ts`, panel, status region, i18n.
- Acceptance: command grammar test; panel renders overview/tickets/health; healthy state takes no space.

## Phase 2 — GitHub source + authorization

### T2.1 GitHub source

- Poll issue/PR comments, new issues/PRs, review comments, tracked check-runs; reply with idempotency marker.
- Acceptance: fixture tests for cursor, dedupe, mention parsing, reply marker; live e2e gated by `KIMI_SUPERAGENT_E2E=1`.

### T2.2 Policy editing and admission

- TUI/API policy editor; allowlist, admission table, bot list, accept mode.
- Acceptance: explicit/inferred behavior matches tests; unlisted addressed defaults to ignore; observe records would-accept.

### T2.3 Mandate revalidation

- Policy version bump; notify affected tickets; revalidate before resume.
- Acceptance: sender removed → resume refused; rule disabled → inferred resume refused; live mandate not revoked immediately.

## Phase 3 — Attention + stop/retry/resume + notifications

### T3.1 Attention queue

- Persist attention; panel answer; resume ticket; expiry.
- Acceptance: blocked → attention; answer resumes; restart keeps attention.

### T3.2 Stop/retry/resume

- Panel stop withdraws mandate; thread stop goes through Eval; retry opens a new assignment.
- Acceptance: stopped ticket ignores later comments; retry preserves session/dir/branch; stop after retry works.

### T3.3 Notifications

- OS notification when TUI unfocused; WS `superagent.attention`.
- Acceptance: no notification for healthy progress; one notification per attention; dedupe across restart.

## Phase 4 — Effects/outbox + crash recovery + health + daemon

### T4.1 Durable effects

- Retry/backoff/order/idempotency; startup requeue.
- Acceptance: kill before reply → restart sends once; failed effect retries; order preserved per ticket.

### T4.2 Health/watchdog

- Source/effect/worker/router health; stall detection.
- Acceptance: 3 source failures → health error; worker 15 min no activity → attention; healthy state quiet.

### T4.3 Daemon

- `kimi superagent start --daemon`, stop/status; reuse ensure-daemon lock/detach pattern.
- Acceptance: TUI exit does not stop daemon; second start returns existing instance; idle exit only when no tickets.

## Phase 5 — Feishu + web + auto + docs

### T5.1 Feishu source

- Webhook or long connection; mention/direct message; reply.
- Acceptance: Feishu mention creates ticket; reply returns to thread; signature/verification tested.

### T5.2 Web panel contract

- REST/WS endpoints; external code-app panel.
- Acceptance: list/answer/stop from web; same state as TUI.

### T5.3 Auto mode and rules

- Rule editor; matching/evidence; observe→auto rollout.
- Acceptance: auto accepts only allowlisted inferred candidates with a matching rule; no match → ignore.

### T5.4 Docs and release

- User guide, slash command/tools/config/env reference, changeset, screenshots.
- Acceptance: docs build; locale keys; changeset names experimental enablement.

## Verification commands

```sh
(cd packages/agent-core-v2 && bun test --isolate test/features/superAgent/core)
(cd packages/agent-core-v2 && bun test --isolate test/features/superAgent)
bun run test --package=agent-core-v2
bun run test --package=kap-server
bun run test --package=@moonshot-ai/kimi-code
bun run gen:manifests
bun run typecheck
bun run check:lint
bun run check:no-comments
bun run check:prompt-ownership
cd tools/review && zig build && zig build test && ../../tools/review/zig-out/bin/review
```
