---
'@moonshot-ai/core': patch
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kap-server': patch
'@moonshot-ai/kimi-code-sdk': patch
---

Support optional per-provider `ca_cert` PEM bundles across the HTTP/TLS fetch transport, Google GenAI protocol endpoints, provider config/catalog schemas, and KAP host provider management routes, while surfacing underlying Node TLS error codes when certificate verification fails.
