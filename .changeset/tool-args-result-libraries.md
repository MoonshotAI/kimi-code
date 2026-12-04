---
'@moonshot-ai/core': patch
'@moonshot-ai/agent-core-v2': patch
---

Return invalid tool call arguments as a failed tool result instead of retrying the model request with a temporary system reminder. Tool call arguments that are not a JSON object are normalized to an empty object with an `argumentsError` detail that persists across session restore and replay without leaking into outbound provider payloads. The tool executor validates arguments before running tool hooks and includes the received arguments in validation errors.
