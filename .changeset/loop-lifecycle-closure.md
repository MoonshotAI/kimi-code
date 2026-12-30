---
'@moonshot-ai/core': patch
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kap-server': patch
'@moonshot-ai/acp-server': patch
'@moonshot-ai/kimi-code': patch
---

Emit `turn.starting` and `step.starting` before their `.started` frames, close blocked and cancelled windows with paired `.started`/`.ended` events, add `Loop.onDidChangeState`, and keep cancelled start-zone input out of model requests while leaving 1.x persistence unchanged.
