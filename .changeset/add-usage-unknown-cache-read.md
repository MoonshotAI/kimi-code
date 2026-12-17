---
"@moonshot-ai/core": patch
---

Keep cache-read usage unknown when summing token usage that never reported it, instead of turning it into a reported 0. An explicit `cacheReported` flag on either side now carries through the sum and stays true only when both sides reported cache usage.
