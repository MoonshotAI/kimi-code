---
"@moonshot-ai/agent-core-v2": patch
---

Label the task runtime field as `task_elapsed` in `TaskOutput` and `TaskStop` (and `TaskList` / `WaitFor`) instead of `Wall time`, and add a sentence to `TaskOutput` stating how long this call waited before retrieving the output. `TaskOutput` and `TaskStop` continue to omit the outer tool-execution `Wall time` header.
