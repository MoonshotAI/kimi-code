---
"@moonshot-ai/core": patch
---

Normalize mixed-type enums, type arrays, parent types beside anyOf/oneOf, conjunctive $ref siblings, anchors, draft-07 tuple items, and circular or unresolvable local $refs when lowering tool schemas for Kimi, while pruning required entries missing from properties and bounding deep definition expansion without mutating shared tool parameters.
