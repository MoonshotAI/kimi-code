---
'@moonshot-ai/agent-core-v2': patch
---

Expose the prompts admitted as queued through the loop service, so a prompt accepted as an immediate turn is not reported as queued while the agent loop is still starting.
