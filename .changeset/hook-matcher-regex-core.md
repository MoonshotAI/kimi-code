---
"@moonshot-ai/agent-core-v2": patch
---

Run configured hooks again when their `matcher` uses lookarounds, backreferences, or nested repetition, or is longer than 256 characters. The linear-pattern limit now applies only to hooks that UI extensions register at runtime.
