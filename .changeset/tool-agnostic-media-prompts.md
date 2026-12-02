---
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/kap-server': patch
---

Shorten compressed-image captions and downsampled media notes to state only the compression facts and saved original path without tool-specific crop instructions, make MCP attachment notices and oversized-image errors tool-agnostic, and remove the `ReadMediaFile` cross-reference from `Read`'s description.
