---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/kimi-code": minor
"@moonshot-ai/kimi-code-sdk": patch
---

Add Tower handover mode (`/tower handover`, using the existing `tower` experimental flag): bounded delegation on an existing Tower board with live-board-aware charter candidates and takeover, previous-charter defaults (`tower.status().lastHandover`), first-principles TDD for new bets, external-reference guidance, handover `AskUserQuestion` veto and accurate permission restore reporting, TUI footer `handover` status chip and business-readable exit reports (journal summary, worker and review excerpts, Git commits).
