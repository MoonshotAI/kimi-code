---
"@moonshot-ai/agent-core-v2": patch
---

Preserve explicit `mission_id` as `reviewMissionId` when spawning a Tower reviewer so `TowerMerge` resolves reviews even when `review_target` is a commit SHA instead of a branch name.
