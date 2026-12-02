---
"@moonshot-ai/agent-core-v2": patch
---

Rehydrate restored `blobref:` image and video parts from the agent blob store before sending requests, fall back to local inline media when an uploaded `ms://` reference is rejected with a generic 400 despite a healthy file probe, and persist proven media rejections across session resumes.
