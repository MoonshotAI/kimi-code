---
'@moonshot-ai/agent-core-v2': patch
---

Rebuild a tool result exactly as it was sent live when a session is restored, a conversation is forked into a side agent, or a restored session compacts. The note now always follows the output as its own last text part, and reading it back strips only that exact part instead of guessing from the end of the output text. Before, a tool result with an empty note, an output ending with a newline and the note, or an output equal to the note was sent differently after one of these operations, which broke the prompt cache prefix from that result on. Live requests do not change.
