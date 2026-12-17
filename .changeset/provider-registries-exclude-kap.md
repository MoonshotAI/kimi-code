---
"@moonshot-ai/kap-server": minor
---

Add `DELETE /provider_registries/{registry_id}` to remove an imported api.json source with its providers and models, report the owning registry on provider items, and make deleting one provider of a registry record it in the registry's `exclude` list (deleting the last one removes the registry).
