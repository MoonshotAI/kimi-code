---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/kimi-code": minor
"@moonshot-ai/kimi-code-sdk": minor
"@moonshot-ai/app-core": minor
"@moonshot-ai/kap-server": minor
"@moonshot-ai/app-i18n": patch
"kimi-code-app": minor
---

Spec mode no longer ends when the spec is approved: approval freezes the three documents and starts a persistent spec-goal run that continues automatically until an independent verifier passes. Specs and plans are preflighted before approval, `/spec resume` continues a blocked run, and `verification.md` records the per-requirement and per-task evidence.