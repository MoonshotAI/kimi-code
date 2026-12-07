---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
"@moonshot-ai/kimi-code-sdk": patch
"@moonshot-ai/klient": patch
"@moonshot-ai/acp-server": patch
---

Add opt-in Auto Review for Bash and MCP tool calls that Always Ask would prompt for, with session- and agent-scoped review services, ancestry authorization and call-decision snapshots, fallback to native permission handling when the reviewer is unavailable, and optional `auto_review` and `approval_detail` fields and events across KAP, SDK, and ACP.
