---
"@moonshot-ai/klient": minor
---

Resolve prompt submissions with an admission acknowledgement (`prompt_id`, `submitted`, `accepted_as`) instead of a turn id and turn launch wait. Steering and skill activation now resolve with `prompt_id`, `created_at`, `state` (`running` or `queued`), and `steered` rather than a `turn_id`, and skill activation accepts an optional `promptId`.
