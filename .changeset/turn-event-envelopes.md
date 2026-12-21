---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kap-server": patch
"@moonshot-ai/klient": patch
"@moonshot-ai/kimi-code-sdk": patch
"@moonshot-ai/kimi-code-product": patch
---

Open a step only for each model-and-tool cycle while appending input messages at turn level inside a single turn lifecycle, record prompts blocked at turn start as payload-only appends so their text never enters the model context or the session log, carry authoritative origin, prompt ids, and converged outcomes on turn start and end events, and run post-turn scheduling outside the durable commit critical section. A prompt blocked by a hook now ends with a paired `turn.started` / `turn.ended` whose outcome is `blocked`, whose error carries the hook reason, and whose `promptIds` name the blocked prompts; KAP turns expose the same ids as an optional `prompt_ids`.
