---
'@moonshot-ai/kap-server': patch
---

Stop listing a prompt accepted as a turn in the WebSocket queue frame while the agent is still starting; queue frames now only carry prompts accepted as queued.
