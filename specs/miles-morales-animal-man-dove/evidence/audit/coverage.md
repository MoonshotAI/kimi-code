# Findings and coverage (T3.6)

## Status counts

| severity | fixed | accepted-risk | open |
|---|---|---|---|
| high | 0 | 0 | 0 |
| critical | 0 | 0 | 0 |
| medium | 1 | 0 | 0 |
| low | 0 | 2 | 0 |

F-001 is fixed with a fail-before/after log. F-002/F-003 are residual resource-limit tests that the revised T3.1 scope (S1/S4 + one full face) does not require; they stay as follow-up accepted-risk items.

## Coverage

- S1 remote NDJSON: D1–D9 filled in `S1.md`; 4 adversarial tests added in `packages/agent-core-v2/test/remote/protocol.test.ts`; whole file 23 pass / 0 fail.
- S4 LLM stream: D1–D9 filled in `S4.md`; 5 adversarial tests added in `packages/core/test/llm/delta/adversarial.test.ts`; file 5 pass / 0 fail.
- T4.1 package graph: nested-workspace attribution defect found and fixed; `scripts/test/package-graph.test.ts` 3 pass / 0 fail, with a fail-before log.

## Not covered (coverage plan, follow-up)

| surface | planned tests | planned suites |
|---|---|---|
| S2 session index | empty/corrupt index, truncation, duplicate ids, large records | `packages/agent-core-v2` |
| S3 config/policy | fail-closed managed policy, invalid sections, precedence | `packages/agent-core-v2` |
| S5 KAP routes/WS | unknown event, out-of-order frames, cancel, error mapping | `packages/kap-server`, `packages/app-core` |
| S6 concurrency/locks | lock contention without real sleeps, stale locks, release ordering | `packages/agent-core-v2`, `packages/minidb` |
| S7 auth/retry | token refresh races, 401 mapping, retry-after bounds | `packages/oauth` |
| S8 TUI input/stream | typing during stream, cancel race, session switch, unknown tool, width/escape | `apps/kimi-code` |
| S9 app-client state | session-switch race, stale response, reconnect overwrite, unavailable model | `packages/app-client` |

This is not a whole-repository proof. The audited surfaces are S1, S4 and the package-graph tool; every other surface remains a plan.
