---
"@moonshot-ai/agent-core-v2": patch
---

Grant declared sandbox, scope, and network permissions automatically by default during local plugin development and file-watch hot reloads instead of leaving them pending user confirmation, while keeping local child-process trust unapproved until explicitly confirmed once. Pass `grantPermissions: false` when unapproved permission gating is still needed.
