---
"@moonshot-ai/agent-core-v2": patch
---

Report reviewer token usage and request id on the `auto_review_decision` telemetry event, and add a bounded `failure_reason` for failed reviews: an `api_error` error type for reviewer request failures, `deadline` when the review timeout fires, `config` for invalid review configuration, `invalid_response` when every attempt returns an unparseable decision, or `tool_call` when the reviewer attempts a tool call. Token counts are summed over retried attempts and only include provider-reported usage.
