---
"@moonshot-ai/acp-server": patch
---

Route ACP session cancellation to engine-started turns when no prompt request is in flight, and cancel an active engine-started turn before launching a newly submitted prompt instead of rejecting it as busy.
