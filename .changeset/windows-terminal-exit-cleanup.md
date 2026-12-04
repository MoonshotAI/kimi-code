---
"kimi-code-app": patch
---

Fix the built-in terminal on Windows 11 24H2 and later leaving a console host process and memory behind after its shell exits. Programs the shell left running in the background, for example with `start /b`, now stop when the shell exits, as they already did when the terminal tab was closed.
