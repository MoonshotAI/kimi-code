---
"@moonshot-ai/acp-server": patch
---

End the tool cards of calls cut off by a dropped or failed model request with `failed` when the retry does not repeat them, also after `session/resume`. After `session/resume` or `session/load`, send a full `tool_call` the first time an unfinished call is mentioned, without the terminal it used before.
