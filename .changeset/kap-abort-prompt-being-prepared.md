---
'@moonshot-ai/kap-server': patch
---

`POST /sessions/{session_id}/prompts/{prompt_id}:abort` now stops a prompt submission that the server is still preparing: it answers `{ aborted: true }` at once and the prompt is retracted when it reaches the agent, before any `UserPromptSubmit` hook or model request. It used to answer `40402` and let the prompt run. Skill activations still being prepared keep answering `40402`.
