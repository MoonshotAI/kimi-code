---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Record the configured provider name and wire protocol in step-end loop events and expose both on turn item `debug`, where `provider` now carries the provider name instead of the protocol.
