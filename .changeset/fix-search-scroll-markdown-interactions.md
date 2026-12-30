---
"kimi-code-app": patch
---

Fix transcript search, scroll, and Markdown interaction regressions: ignore scroll chrome mutations in search observer, cache search context across turns, preserve punctuation classes and search scroll across code enhancement, prevent table action mount jump and KeepAlive observer loss, and tighten DOM-vs-model search parity across TurnFold, NotifyUser, CronList, WaitFor, Edit, OutputPanel, and details disclosures.
