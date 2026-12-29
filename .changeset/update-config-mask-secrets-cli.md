---
"@moonshot-ai/kimi-code": minor
---

Add kimi config draft and kimi config apply to inspect and edit configuration through local masked candidates with local secret restoration, and switch /update-config to use them so stored API keys stay out of model context while kept keys are preserved on apply. Run /update-config for the guided flow, or kimi config draft --print to view masked config without writing files.
