---
"@moonshot-ai/kimi-code-sdk": patch
---

Sign-in, sign-out and workspace switching through the harness now read and write config.toml through the engine's config service instead of the SDK's own config schema, so configs the engine accepts no longer make them fail, and sign-out keeps unrelated `[services.*]` entries. They only write the sections the operation changed, and like other engine writes they leave fields bound to environment variables such as `KIMI_WEB_SEARCH_BASE_URL` as they are in the file. The auth facade takes an optional config store; without one it keeps reading and writing the file directly, and it only re-reads config.toml after an operation when a config update callback is set.
