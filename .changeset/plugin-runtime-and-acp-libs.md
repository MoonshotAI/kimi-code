---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Cancel active external ACP and plugin backend runs when an in-progress virtual tool execution is aborted, recompute prior conversation context when an ACP process restarts and `session/load` falls back to `session/new`, clear `POST` request bodies and body headers on `301`/`302`/`303` redirects to `GET` for dynamic HTTP providers, preserve contained relative symlinks when copying Git plugins to managed storage, handle spaceless ESM imports, circular or partial module-map fallbacks, and lexical `import.meta.url` resolution in inline UI plugin modules, and unmount marketplace-bound page views when their page registration is disposed.
