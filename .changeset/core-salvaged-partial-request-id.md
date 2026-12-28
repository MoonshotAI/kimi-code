---
'@moonshot-ai/core': patch
---

Retire `attributes.source: 'salvaged'` and `message.appended` `source: 'partial'`: assistant messages settled from done, failed, or aborted LLM outcomes all carry `attributes.source: 'llm'` and `message.appended` `source: 'llm'`, while interruption and failure facts remain on `llm.ended.outcome`, `step.ended.outcome`, and `turn.ended.outcome`. Loop outcome normalization clears stale `partial` flags from settled salvaged messages so their text stays in subsequent model requests, reserving `attributes.partial` for unsealed exchanges. Response header processing no longer overwrites an existing `requestId` with an empty or missing header value, and `projectMessages` reads partial and tool metadata exclusively from `Message.attributes`.
