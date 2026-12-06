---
"@moonshot-ai/agent-core-v2": patch
---

Stop the session index mirror from waking every 100 ms after it gives up on a failing query store, while no index generation is published, or once its queue is empty. It now retries on the next recorded summary or when the index publishes a generation, and waiting for a generation no longer counts toward giving up.
