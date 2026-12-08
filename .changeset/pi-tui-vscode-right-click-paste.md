---
"@moonshot-ai/pi-tui": patch
---

Fix right-click selection copying in terminals that paste on right-click themselves (VS Code, Tabby): the terminal's own bracketed paste is swallowed when the click copies a selection, and right-click no longer injects a duplicate paste after copying.
