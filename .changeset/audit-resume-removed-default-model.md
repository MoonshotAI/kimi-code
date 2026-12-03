---
"@moonshot-ai/kimi-code": patch
"@moonshot-ai/kimi-code-sdk": patch
---

Resume a session whose configured default model has been removed instead of failing: the session keeps the model it already used, the resume summary carries a warning, and switching the recovered session to an available model now applies to its next prompt. Print mode authenticates with the resumed session's model rather than the configured default.
