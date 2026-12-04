---
'@moonshot-ai/core': patch
'@moonshot-ai/agent-core-v2': patch
---

Return invalid tool call arguments as a failed tool result instead of retrying the model request with a temporary system reminder. Tool call arguments that are not a JSON object (including whitespace-only text) are normalized to an empty object with an `argumentsError` detail that persists across session restore and replay without leaking into outbound provider payloads, and are rejected before any tool hooks run. Schema validation runs after `validating` gates and before tool preparation and execution, includes the received arguments in the error text, and emits the post-`afterExecute` result in `ToolResultEvent.output` so live events match persisted history.
