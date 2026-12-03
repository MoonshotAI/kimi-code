---
"@moonshot-ai/kap-server": patch
---

Make `GET /api/v1/worktrees` return immediately with an optional `size_status` field (`pending`, `measuring`, `ready`, or `failed`) per worktree, and make `refresh=sizes` schedule background disk-usage recomputation with bounded concurrency instead of waiting for every directory measurement. Callers that need final sizes after `refresh=sizes` now poll until `size_status` is `ready` or `failed`, treating `failed` as settled with an unavailable size until the next `refresh=sizes`. Cache unchanged Git worktree listings by repository metadata and index session working directories by path to avoid repeated Git scans and quadratic session matching. On non-Windows hosts, `du -sk` falls back to the built-in directory walker when `du` cannot be spawned, while real `du` errors still mark that worktree `failed`.
