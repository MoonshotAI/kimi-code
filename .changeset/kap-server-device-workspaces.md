---
"@moonshot-ai/kap-server": patch
"@moonshot-ai/kimi-code-product": patch
---

`devices=include` on the workspace and session lists merges every workspace a device lists, implicit ones included, instead of only managed projects. Implicit workspace ids from a device carry an `@<device_id>` suffix so the same directory on two machines stays apart, and a `workspace_id` filter with that suffix goes only to that device. Add the shared helpers that qualify and parse these ids.
