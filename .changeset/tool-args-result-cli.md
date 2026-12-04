---
'@moonshot-ai/kimi-code': patch
---

Show invalid tool call arguments as a failed tool result so the agent can correct the call instead of ending the turn with a provider error. Invalid calls are no longer retried transparently in the background: the failed tool call, the assistant text before it, and its token usage are now kept visible in the conversation.
