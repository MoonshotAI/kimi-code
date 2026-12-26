---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Only sub-sessions show the steps of a turn: the coordinator of a project chat no longer gets TurnProgress, and a call is refused like its other missing tools. TurnProgress asks for 3 to 7 short plain steps of at most 60 characters and, on the first call of a turn, a one-sentence `intro`, which sub-sessions report as `turn_intro` next to `turn_progress`.
