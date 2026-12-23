---
"@moonshot-ai/acp-server": patch
---

Track every in-flight agent-started turn instead of only the latest one, so a queued follow-up turn (such as a `Stop` hook continuation or goal step) no longer overwrites an earlier turn whose `turn.ended` is still buffered behind a pending prompt launch acknowledgement.
