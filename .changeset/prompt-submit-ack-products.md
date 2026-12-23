---
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
---

Sending a message no longer waits for prompt hooks or the turn to start, and a message whose prompt hook fails before its turn starts now shows the hook error in the conversation instead of a send-failure notice. Stopping a message before the server has queued it puts the message and its attachments back in the input box as a draft and never sends it to the model.
