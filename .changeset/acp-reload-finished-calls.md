---
"@moonshot-ai/kimi-code": patch
---

Fix tool calls that stayed "in progress" for good when an editor reopens a session of `kimi acp` that is still at work: calls that had finished while another one was still running, and background commands that end after the session was resumed.
