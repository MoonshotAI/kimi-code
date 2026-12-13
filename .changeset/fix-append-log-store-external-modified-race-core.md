---
"@moonshot-ai/core": patch
---

Track committed rewrite epochs and latest completed read sequence in AppendLogStore so failed rewrites and failed stats do not corrupt external modification baselines.
