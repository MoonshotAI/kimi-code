---
"@moonshot-ai/kap-server": patch
---

Send the model context the chat leaves out — reminders, skill and hook text, trigger prompts, dynamic tool schemas, and the latest system prompt and tool definitions — to WebSocket subscriptions that set `debug_context: true`, and serve the same turns on a hidden `debug-turns` route. Subscriptions without the flag receive the same frames as before.
