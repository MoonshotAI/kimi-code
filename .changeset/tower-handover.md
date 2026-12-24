---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/kimi-code": minor
"@moonshot-ai/kimi-code-sdk": patch
---

Add Tower handover mode (`/tower handover`, using the existing `tower` experimental flag): bounded delegation on an existing Tower board with live-board-aware charter candidates and takeover, previous-charter defaults (`tower.status().lastHandover`), 4-question charter including deliverable level bar (`deliveryLevel`: `poc` / `demo` / `commercial`) and optional delayed/off-peak start (`startAt`, persisted schedule, pre-start message cancels), first-principles TDD for new bets, external-reference guidance, handover `AskUserQuestion` veto and accurate permission restore reporting, TUI footer `handover` status chip and business-level exit reports (journal Diagnosis, Decisions, Final Summary and contract goal excerpts plus Git evidence, without field/file-dump details). Also spills truncated `TowerExec` sandbox output (over 12,000 chars or 500 lines, up to 512,000 chars) to a task output file readable with Read/Grep while keeping the 12,000-char inline cap.
