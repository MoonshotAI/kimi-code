---
"@moonshot-ai/agent-core-v2": patch
---

Defer synthesized steer turn boundaries until after an unclosed physical step ends when normalizing legacy 1.x wire records, so partial assistant replies recorded before the step ends stay in the restored model context and keep their original turn and step attribution.
