---
"@moonshot-ai/agent-core-v2": patch
---

What the user writes in a project's main chat now counts when auto review decides about a tool call in a sub-session: a permission that names the action and target, a "yes" to the coordinator's question, or a later "don't". A message forwarded to a sub-session counts only when it matches a message of the user, and the coordinator saying that the user approved something authorizes nothing.
