---
"@moonshot-ai/kimi-code": minor
---

External hooks can now return structured `hookSpecificOutput` instructions: `additionalContext` on SessionStart injects model-visible context, `updatedInput` on PreToolUse rewrites the tool call before checks and execution, `updatedToolOutput` on PostToolUse replaces the tool result, and the Stop payload gains `response_text`, `transcript_path`, and a truthful `stop_hook_active`.
