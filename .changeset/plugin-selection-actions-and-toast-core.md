---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/klient": patch
---

Parse optional top-level `selectionActions` entries in `kimi.plugin.json` (up to 4 per plugin, supporting string or locale-map `title` and local/builtin `icon` inheriting `manifest.icon`), localize `selectionActions` titles, and expose `selection_actions` in plugin UI manifest schemas.
