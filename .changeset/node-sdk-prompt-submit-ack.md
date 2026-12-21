---
"@moonshot-ai/kimi-code-sdk": minor
---

Resolve prompt submissions once the prompt is admitted instead of after turn launch. Skill prompt and activation submissions now resolve with a submission receipt carrying `promptId`, `createdAt`, `state`, and `steered` rather than `turnId`, steering receipts likewise omit `turnId`, and skill activation accepts an optional `promptId` option. Because a subagent prompt is admitted without waiting for its turn to start, the parent's `subagent.spawned` / `subagent.started` and task `tool.updated` events now arrive before the subagent's own `turn.prompt` / `turn.started` / `turn.step.started` events.
