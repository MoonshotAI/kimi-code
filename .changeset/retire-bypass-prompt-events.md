---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
"@moonshot-ai/kimi-code-sdk": patch
"@moonshot-ai/klient": patch
---

Retire the five bypass `Prompt*` Event2 classes and remove all v1 prompt DTOs and client seeding from the engine so Core `LoopEmitted` prompt events have no same-name schema collision. Engine services consume Core `prompt.*` / `turn.*` facts directly, and KAP `ConversationFeed` folds Core `prompt.canceled` and `turn.ended` statelessly in parity with 1.x replay. The v1 `prompt.submitted` / `prompt.queued` / `prompt.steered` / `prompt.completed` / `prompt.aborted` projection is now privately owned by `@moonshot-ai/kimi-code-sdk` (preserving cold-restore seeding and `turn.ended` terminal ordering). `@moonshot-ai/klient` no longer synthesizes `prompt.completed` or `prompt.aborted`: consumers read Core `turn.ended` (with `outcome` and `promptIds`, emitted before any synchronous `error` event) for turn settlement, and Core `prompt.canceled` (`canceled: true`) for queued-prompt withdrawal. Fix `queueLength` for queued `prompt.notified` admissions to include the notified prompt itself.
