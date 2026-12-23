---
"@moonshot-ai/agent-core-v2": patch
---

Read an optional top-level `locales` directory from flat plugin manifests (taking priority over `interface.locales`), accept per-locale `description`, `pages`, `panels`, `sessionCards`, and `settings` title overrides, apply them to plugin summaries, details, and previews when a locale is requested, and generate Plugin Dev scaffolds that respond to both theme and locale changes.
