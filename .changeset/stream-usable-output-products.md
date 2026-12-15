---
'@moonshot-ai/kimi-code': patch
'kimi-code-app': patch
---

Keep streamed model responses that end without a finish event when they already contain text or tool calls, instead of discarding the output and retrying. Streams that stop mid-response without a finish event are no longer retried automatically once visible output has been received.
