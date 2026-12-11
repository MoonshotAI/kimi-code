---
'@moonshot-ai/core': patch
---

Accept streaming responses that produced non-empty text or tool calls when the stream ends without a terminal finish event instead of failing them as retryable provider errors. Streams without usable output (empty, thinking-only, or whitespace-only) and no finish event still fail as retryable errors.
