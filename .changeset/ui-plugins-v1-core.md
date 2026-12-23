---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/klient": minor
---

Add flat top-level UI extension manifest parsing (`apiVersion`, `pages`, `panels`, `sessionCards`, `settings`, `permissions`), two-tier trust and fail-closed permission governance including `plugins:manage` and backward-compatible legacy permission normalization, encrypted secret settings, global and workspace-scoped key-value and isolated plugin data storage, dynamic runtime tool and hook registration, local modification detection (`installedContentHash` / `locallyModified`) and Monorepo subdirectory Git update checks, and on-demand Plugin Dev session mode with extension scaffolding, static validation, in-place hot-reload installation, and classified diagnostic log inspection behind the `ui_plugins` experimental flag.
