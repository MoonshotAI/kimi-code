---
"@moonshot-ai/kimi-code": patch
---

Fix SuperAgent tickets that could stall: an answer is no longer blocked behind an older pending delivery, a question that expires is asked again instead of leaving the ticket stuck, and a ticket that ends no longer keeps an unanswerable question.
