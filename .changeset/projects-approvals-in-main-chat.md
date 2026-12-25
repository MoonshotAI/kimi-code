---
"@moonshot-ai/agent-core-v2": patch
---

When auto review blocks a tool call in a project sub-session, the user can approve it in the project's main chat: the next review reads what the user wrote there, with the question it answers and in the order it was written. A later "don't" stops it again. A message forwarded to a sub-session counts only when it matches a message of the user, and the coordinator saying that the user approved something authorizes nothing.
