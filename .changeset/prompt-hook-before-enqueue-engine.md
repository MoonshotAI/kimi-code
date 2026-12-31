---
"@moonshot-ai/core": patch
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/kimi-code-sdk": patch
"@moonshot-ai/acp-server": patch
"@moonshot-ai/klient": patch
---

Make the core turn.starting hook purely observational (blocked verdicts and failures never stop a turn; failures inject a hook.failed reminder) and drop the start-blocked turn outcome state. Gate user prompt admission ahead of queueing: submit and sendNow return promises settled after per-submission FIFO admission, each submission runs its prompt hook once, blocked submissions reject with PROMPT_BLOCKED without enqueueing, opening a turn, or persisting records, promotion never reruns the hook, and cancellation or close aborts an in-flight check; queued-steer check APIs are removed, 1.x blocked turn records decode as failed outcomes for replay, ACP returns prompt-blocked errors from the launch rejection, and the in-memory transport preserves the prompt.blocked error code.
