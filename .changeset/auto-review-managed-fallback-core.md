---
"@moonshot-ai/agent-core-v2": patch
---

Load the `auto_review` named client configuration whenever a managed Kimi Code model is registered in the provider catalog (not only when the main model is managed), fall back to the main model when the cloud configuration omits `model`, silence `auto_review_unavailable` warnings on review timeouts, and update the `auto_review` flag description.
