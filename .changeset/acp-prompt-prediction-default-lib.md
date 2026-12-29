---
'@moonshot-ai/agent-core-v2': patch
---

Default prompt prediction to on only for CLI and desktop client kinds (TUI, web, and desktop app); ACP, VS Code, and other named client kinds require an explicit `promptPrediction.enabled = true`.
