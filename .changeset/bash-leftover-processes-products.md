---
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
"kimi-code": patch
---

Stop processes a Bash command leaves running after it exits, such as servers started with `&` or `nohup`; set `bash_keep_leftover_processes = true` under `[task]` to keep them running as before.
