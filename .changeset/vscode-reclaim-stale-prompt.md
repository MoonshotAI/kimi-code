---
"kimi-code": patch
---

Reclaim idle VS Code session turns that emit no active-turn SDK events past the stale-turn timeout (default 5 minutes, configurable or disabled via `KIMI_VSCODE_STALE_TURN_TIMEOUT_MS=0`) so a hung stream does not permanently block subsequent prompts.
