---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
---

Bound compaction summary requests to the latest usage-anchored assistant message (`[0..k]`), pairing its tool calls with short `[Tool result omitted for compaction]` placeholders instead of sending large trailing tool outputs, while still replacing the full closed tool exchange in session history. This prevents concurrent large tool results from pushing compaction or overflow-recovery requests past the model context window and clamping the summary completion budget to 1 token, keeps unsettled parallel tool exchanges intact after compaction so late results stay paired, and shrinks the oldest history instead of retrying the same request when a window-squeezed summary stops during thinking without producing text.
