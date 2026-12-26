---
'@moonshot-ai/core': patch
---

Populate `tool.ended.result` at the source for every tool exit (with `stopTurn*` mirrored from `ToolCallOutcome` and `note` carried structurally on `ToolResult.note` and `ToolMessage.attributes.note`), and make core the single source of `turn.ended` `durationMs`, `stopReason` (reserved for `prompt_only`, `stop_turn`, and `toolDedupe`), and `requestId` (reports the current step's settled `requestId` or failed request's id without falling back to an earlier step, and clears on aborted or prompt-only turns). Failed `LlmOutcome` top-level `requestId` is now backfilled at the `llm/` source from error responses, and `turn.ended.requestId` passes it through directly.
