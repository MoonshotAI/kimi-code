---
'@moonshot-ai/kap-server': patch
---

The `session` frame pushed when a session is archived now always carries `last_turn_outcome`. It was missing whenever the frame was built before the archived session finished closing, which is the usual timing with the session index read model on.
