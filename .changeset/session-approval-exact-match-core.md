---
"@moonshot-ai/agent-core-v2": patch
---

Match session-approval rules literally against each call's approval rule for all tools instead of glob matching, record per-task rules for task tools and per-job rules for CronDelete, and let existing CronCreate session rules take effect.
