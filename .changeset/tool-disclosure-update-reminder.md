---
"@moonshot-ai/agent-core-v2": patch
---

Classify runtime tool updates by parameter schema and description instead of the full version signature: ignore disclosure-only or source-only differences, deliver description-only updates as a reminder with the new description without unloading the tool or requiring reselection, and keep the existing reload gate and frozen-baseline reminder for parameter changes.
