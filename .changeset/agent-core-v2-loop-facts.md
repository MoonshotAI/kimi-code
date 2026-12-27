---
'@moonshot-ai/agent-core-v2': patch
'@moonshot-ai/core': patch
---

Align loop history, journal, and prompt projection with slimmer core lifecycle facts: preserve tool result notes and error flags in core attributes, read step timing from `llm.ended`, settle `TurnCancel(active)` before `loop.abort()` without `includeStarting`, and drop the unused `unappendedUserPrompt` helper.

Keep starting-window cancellation parity via `Loop.cancelStarting(promptId, reason?)`: targeted cancellation withdraws any pending `normal`/`notify` input from an unannounced turn regardless of reason without re-queueing, while turn-level user interruption only withdraws user inputs and returns non-user notifications to `inbox.notify`.
