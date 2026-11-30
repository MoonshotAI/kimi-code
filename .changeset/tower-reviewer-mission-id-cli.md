---
'@moonshot-ai/kimi-code': patch
---

Fix Tower reviewer spawns with an explicit `mission_id` and commit SHA `review_target` so the review is bound to the mission and discovered by `TowerMerge`. Tower is experimental; enable it with `[experimental] tower = true` in `config.toml` or `KIMI_CODE_EXPERIMENTAL_TOWER=1`.
