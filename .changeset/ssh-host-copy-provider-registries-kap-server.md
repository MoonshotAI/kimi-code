---
"@moonshot-ai/kap-server": patch
---

Copy the provider registry entries that copied model providers reference when copying providers to an SSH host, and skip registry providers whose registry is missing, uses only `api_key_env`, or points at a loopback address, so copied providers no longer fail on the host with a missing provider registry error.
