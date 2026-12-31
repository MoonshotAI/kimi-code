---
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kap-server': patch
---

Move the configuration, model, provider and sign-in operations of the KAP API into the engine so hosts can call them without HTTP; the REST contract is unchanged.
