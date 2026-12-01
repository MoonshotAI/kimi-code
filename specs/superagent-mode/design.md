# Super Agent 模式 — Design

## Architecture

```
kimi web / kap-server
  └─ SuperAgentRuntime (App scope)
       ├─ SourceRegistry (GitHub / local inbox)
       ├─ SuperAgentEngine (single writer)
       │    ├─ Intake / Evals / Tickets / Assignments / Replies / Attention
       │    └─ SuperAgentStore (state.json + events.jsonl + lock)
       ├─ Effects (assess / launch / deliver / reply / notify / resume)
       └─ Health

router session: superagent-router-<workspace>
  └─ superagent-router profile + SuperAgentRoute

worker session: superagent-worker-<ticket>
  └─ superagent-worker profile + own git worktree
```

### Why an engine feature

- 需要原生工具、持久状态模型、per-turn 注入、权限否决、session 创建；插件不具备这些能力。
- 独立 App 会重复引擎能力，并与 session 锁、idle reclaim、工具注册冲突。
- 领域层保持纯函数；host/session/工具只是适配器，后续可拆独立 host。

### Why independent sessions

- subagent 继承调用者 cwd，不能按工单绑定独立 worktree。
- session 支持显式 id、独立目录、持久 journal、resume，天然适合工单执行器。
- router 独立于用户 TUI session，不参与 goal/tower/swarm 的 mode mutex。

## Domain model

| Concept | Responsibility | Invariant |
| --- | --- | --- |
| Source | 事件流 + cursor + 回复通道 | 重启不重放；过滤自身/bot/范围外事件 |
| Trigger | 不可变事件 | `source + externalId` 幂等 |
| Thread | 事件时间线 | 同一 Thread 同时只跑一个 Eval |
| Policy | 版本化准入规则 | version 覆盖规则、模式、每 Source 策略 |
| Eval | Gate + Assessment | explicit 可直通；inferred 必须 Assessment |
| Mandate | accept 的授权 | 不可变；revalidate 才能恢复 |
| Ticket | 授权工单 | 自持状态；PR 结果决定完成 |
| Assignment | Ticket ↔ worker session | 可多次；最终 Report 才结束 Ticket |
| Subscription | Ticket ↔ Thread | 后续消息 fan-out，不再走 Eval |
| Input | 投递上下文 | note 不授予权限 |
| Report | worker 结构化汇报 | blocked/failed 必带一个具体问题 |
| Attention | 待人工决定 | 持久化；回答后恢复 |
| Effect | 待执行副作用 | 先入库后执行；重试/保序/幂等 |

### Ticket stage

Read top to bottom; first match wins:

```
ended
person/delivery   input delivery failed
person/answer     attention pending
person/review     latest report ready and the ticket follows a pull request
person/blocked    latest report blocked and no human message since
person/failed     latest report failed and no human message since
working/queued    no assignment or pending assignment
idle              latest report waiting, or assignment ended
working           otherwise
```

A `ready` report ends the ticket as `completed` unless it names a pull request; with one bound, the ticket stays open in `person/review` until that pull request is merged or closed.

### State transitions

```
Trigger → Gate → Assessment → accept | attach
  → Ticket + Mandate + Subscription + Assignment
  → worker session + worktree
  → Report(ready)                  → Ticket completed
  → Report(ready, PR) → PR merged/closed → Ticket done
  → human comment → Subscription fan-out → worker resume
  → Report(blocked) → Attention → human answer → resume
  → human stop (panel/API, or router on a follow-up notice) → Mandate withdrawn → Ticket stopped
```

## Authorization

### Gate

Inputs: trigger, thread snapshot, tickets on thread, policy, source scope.

1. Human on allowlist + addressed → `explicit` (`via: addressed`).
2. Admission table cell `explicit` → `explicit`.
3. Follow-up on a thread with participating tickets:
   - listed sender → `explicit` (`via: followup`)
   - unlisted sender + mode != off → `inferred` (`via: followup`)
4. Admission cell `inferred` + mode != off → `inferred`.
5. Bot on bot list + mode != off → `inferred` (`via: bot`).
6. Otherwise `not admitted`.

Default admission cells: listedUnaddressed `inferred`, unlistedAddressed `ignore`, unlistedUnaddressed `ignore`.

### Assessment

- Every enabled rule judged exactly once.
- Accept requires settled direction, at least one matching rule, intent evidence.
- Inferred accept outside `auto` becomes `ignore` with `wouldAccept: true`.
- Missing/extra rule judgement is a hard error, not a silent ignore.

### Mandate revalidation

Before resuming an ended ticket:

- Source still listens to the original thread.
- Sender still allowed (or admission cell still grants original strength).
- Bot still on bot list.
- Matched rules still enabled.
- Inferred mandate still in `auto`.

On failure, ticket stays ended; waiting messages go to Eval if no other ticket owns them.

## Persistence

Directory: `<KIMI_CODE_HOME>/superagent/<workspaceId>/`

- `state.json`: sources, policy, tickets, assignments, attentions, effects, health, lastEventSeq.
- `events.jsonl`: append-only `{seq, at, type, payload}`; torn tail tolerated.
- `lock`: pid/hostname/heartbeat; 15s stale reclaim.
- `worktrees/`, `logs/`.

Write path: append event + fsync → apply in memory → atomic state write (temp+rename). Single writer via async mutex. Startup replays `seq > lastEventSeq`, requeues pending effects, converts running assignments to resume.

Why not SQLite/minidb initially: single user, small ticket volume, no new native dependency, TowerStore already proves the Windows-safe lock/rename pattern. The `SuperAgentStore` interface isolates a later migration.

## Execution

- Router: `superagent-router-<slug>`, read-only render, `SuperAgentRoute` + `SuperAgentStop` + `SuperAgentRead`.
- Worker: `superagent-worker-<ticketId>`, `superagent-worker` profile, `auto` permission, own worktree.
- Worktree: `git worktree add -b agent/<slug>-<id> <stateDir>/worktrees/<slug> <base>`.
- Ticket id bound in worker session metadata; `SuperAgentReport` never accepts ticketId from the model.
- Session id sanitized to `[a-z0-9-]`; never use external input directly.
- Idle reclaim is acceptable: store `workerSessionId`, resume on next input.
- Worker slots: max 3; human input may take one extra slot and has priority.

## Effects

Kinds: `assess`, `launch`, `deliver`, `reply`, `notify`, `resume`.

- Enqueue inside the engine mutation; process after state commit.
- Backoff 2s→60s; reply 5s→300s.
- Ordered per ticket/conversation.
- At-least-once; reply carries an idempotency marker and is checked before resend.
- Startup requeues pending effects; interrupted assignments become `resume`.

## Failure and recovery

- Source poll failure: per-thread error, retry next poll, health after 3 consecutive failures.
- Router turn failure: retry 3 times, then `unavailable` + health.
- Worker launch failure: transient provider/network retry; otherwise ticket `failed` + Attention.
- Worker blocked/failed: no automatic input; human message or retry resumes.
- Host restart: running assignments get recovery note; sessions/dirs/subscriptions survive.
- Lock conflict: `superagent.locked`; no second writer.
- Corrupt journal: truncate at last valid frame; state.json remains authoritative.

## Security

- Gate/Mandate are code-enforced; external text cannot change permissions.
- Worker runs as the current OS user; worktree is not a sandbox. Document container/VM for high-risk use.
- Default no auto-merge; branch protection is the real merge gate.
- Secrets from env/provider config only; never in prompts, tickets, logs.
- Dedicated GitHub account/token recommended; least privilege.

## Rejected alternatives

- Plugin shell: cannot register native tools/durable state/reminders/permission vetoes; not always-on.
- Standalone app: duplicates session/tool/permission/recovery; contends with session locks and idle reclaim.
- Tower as-is: tied to git worktrees/merge protocol and one live coordinator per workspace; not a general ticket store.
- Cron as the scheduler: time-only, session-bound, no external id dedupe or acknowledgement.
- `AgentTask` as ticket store: per-process, reports `lost` on restart.
