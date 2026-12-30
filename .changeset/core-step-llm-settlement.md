---
'@moonshot-ai/core': patch
---

Settle Loop step facts without payload echoes: Loop `llm.ended` carries `LoopLlmSettlement` (`usage`, `requestId`, `timing`, `finish`, `messageId`, or `error`/`reason`) instead of embedding `message` and `headers`, and is included in `LoopRecord`; `step.ended` drops `timing` and `llmTiming` (`LlmMessageTiming` removed). `step.stopping` / `step.continuing` (`StepEndingInput`) now receive the step's `llm` settlement and `tools` (`{ toolCall, outcome: RawToolOutcome }[]` in model-call order). Dead `llm.queued` / `LlmRequestProjection` types are removed, `llm.retry` drops `message`/`headers`/`finish`/`messageId`/`timing` echoes, and `llm.requested` uses numeric `attempt` and `maxOutputTokens` instead of `turnStep`/`kind`/`modelAlias`/`maxTokens` and unused fields.
