---
'@moonshot-ai/kimi-code-account': patch
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kap-server': patch
'@moonshot-ai/kimi-code-sdk': patch
'@moonshot-ai/kimi-code-product': patch
'@moonshot-ai/remote-control': patch
---

Rename the internal workspace package `@moonshot-ai/kimi-code-oauth` (`packages/oauth`) to `@moonshot-ai/kimi-code-account` (`packages/account`) and update workspace dependencies, imports, and bundling references. Exported APIs, subpath exports, and runtime behavior remain unchanged.
