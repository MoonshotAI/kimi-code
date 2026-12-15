---
'@moonshot-ai/agent-core-v2': patch
---

Publish the `line_offset` argument of the text reading tool as a plain integer instead of a union of two integer ranges. Models that cannot interpret union types otherwise send the offset as a string, and the call is rejected before the tool runs.
