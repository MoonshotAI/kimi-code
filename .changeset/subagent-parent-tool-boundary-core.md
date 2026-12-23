---
"@moonshot-ai/agent-core-v2": patch
---

Intersect spawned subagent tool policies with the calling agent's `tools` allowlist and `disallowedTools` denylist so child agents neither offer nor execute tools disabled on their parent.
