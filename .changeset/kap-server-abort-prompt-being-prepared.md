---
"@moonshot-ai/kap-server": patch
---

`POST /sessions/{session_id}/prompts/{prompt_id}:abort` now stops a prompt or skill activation whose submission is still being prepared, waiting until it is handed to the agent, instead of answering `40402` while the prompt goes on to run.
