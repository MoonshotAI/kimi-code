---
"@moonshot-ai/kimi-code": minor
---

Remove global full-text search (`/api/v1/search` and its config keys are no longer available) and replace the minidb session index with a single backend built on Node.js `node:sqlite` that falls back to reading session files directly when unavailable.
