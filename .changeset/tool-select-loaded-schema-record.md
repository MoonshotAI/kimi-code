---
'@moonshot-ai/agent-core-v2': patch
---

Persist a schema hash for every tool loaded through select_tools as a new durable journal record, and let the schema-update reload gate fall back to it when compaction has dropped the loaded schema messages. A deferred tool whose definition changed after it was loaded still has to be reselected after compaction instead of running with arguments shaped for its old schema.
