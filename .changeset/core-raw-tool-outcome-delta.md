---
'@moonshot-ai/core': patch
---

Decouple Loop tool lifecycle events from `ToolMessage`: `tool.ended.outcome` now carries `RawToolOutcome` (discriminated `succeeded` / `failed` / `aborted` / `blocked` with `output`, `isError`, `note`, `durationMs`, `stopTurn*`, and `synthetic`), replacing the embedded `message` and parallel `result` (`ToolEventResult` and `toolEventResult` are removed in favor of `rawToolOutcome`). `tool.delta` now emits live tool status, detached flag, open fields, and streamed `{ offset, text }` output once a tool enters execution or settles (retiring the dead `ToolUpdate` type), and `tool.started` includes prepared `description` plus safely parsed `args` on blocked or aborted fallback paths.
