---
"@moonshot-ai/agent-core-v2": patch
---

Rename `IOAuthService.getTelemetryIdentity` to `resolveIdentity` and return `KimiTokenIdentity | null`. The business-workspace check for tracked client configs now resolves the identity in a single `ensureIdentity` call and classifies it with `workspaceKindOf`.
