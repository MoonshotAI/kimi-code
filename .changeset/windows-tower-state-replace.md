---
'@moonshot-ai/agent-core-v2': patch
---

On Windows, replacing the tower state file retries for about a second while another reader holds it open, instead of failing the update with `EPERM` at once. The state file is never deleted while it is being replaced.
