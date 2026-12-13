---
"@moonshot-ai/kap-server": patch
---

Remove the `environment_id` and `environment_cwd` request parameters and response fields from the KAP session API, remove the session environment endpoints and the host-filesystem `environment_id` parameter, and always create KAP sessions in the local environment.
