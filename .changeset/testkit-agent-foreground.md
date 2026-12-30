---
"@moonshot-ai/testkit": patch
---

Default the `agent()` script builder to `run_in_background: false` unless specified, keeping scripted Agent calls foreground by default while the engine's `Agent` tool defaults to background.
