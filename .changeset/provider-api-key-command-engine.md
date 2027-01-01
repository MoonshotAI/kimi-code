---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/core": patch
---

Add the `apiKeyCommand` provider credential field with lazy shell or argv execution under a 15s timeout, expiry-aware in-process caching and one-time re-run on HTTP 401, apply it to model-list discovery and refresh and to provider search and feedback credentials, reject conflicting credentials and registry-supplied commands, and exclude command-based providers from host-to-host sharing. Core respects non-retryable classifications carried by credential-resolution failures so failing helper commands fail fast instead of retrying with transport backoff.
