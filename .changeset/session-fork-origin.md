---
'@moonshot-ai/kap-server': patch
'@moonshot-ai/kimi-code': patch
'kimi-code-app': patch
---

Expose the direct source session ID as `forked_from` in session API responses (and `forkedFrom` in the app session model), and retry full session index projection before incremental reconciliation when a schema upgrade has not completed.
