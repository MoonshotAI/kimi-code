---
"@moonshot-ai/kimi-code-sdk": patch
---

Add a workspace-only `@moonshot-ai/kimi-code-sdk/lite` entry that loads without the agent engine. It exports everything the main entry does except the in-process engine harness, the configuration RPC client, the Kimi for Coding provider and the deprecated exports. The main entry re-exports it, so its exports are unchanged.
