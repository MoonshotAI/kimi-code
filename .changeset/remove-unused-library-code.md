---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Remove internal helpers and exports that nothing calls, including second copies of the ripgrep runner, the async event queue, the record diff, and the consecutive-user-message merge. Runtime behavior is unchanged.
