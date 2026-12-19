---
"@moonshot-ai/core": patch
---

Parse `google.rpc.RetryInfo` and `Please retry in Xs` retry delays from OpenAI-compatible 429 error bodies, unwrap nested JSON error envelopes, and include attempt counts and suggested wait times when rate-limit retries are exhausted.
