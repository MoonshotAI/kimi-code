---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
---

Derive the session `lastPrompt` and default title from the main agent's input once it enters the conversation, through a single projection that recomputes them from history after undo. Prompt submission no longer waits for session metadata to be written, so a prompt withdrawn right after it is sent is cancelled reliably; a prompt that is rejected, withdrawn before it runs, blocked by a prompt hook, or sent to a non-main agent no longer changes `lastPrompt` or the title. The session list reflects the update before the metadata write reaches the disk.
