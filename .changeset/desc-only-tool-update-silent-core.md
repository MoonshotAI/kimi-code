---
"@moonshot-ai/agent-core-v2": patch
---

Stop reminding the model when a runtime tool changes only its description. The session keeps using the frozen tool definition, and parameter changes keep the existing reload gate or not-applied reminder.
