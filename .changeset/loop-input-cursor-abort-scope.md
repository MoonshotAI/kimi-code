---
"@moonshot-ai/core": patch
---

Keep every not-yet-appended turn input, including the one being appended, in a single loop-owned cursor that returns to the inbox once when the turn ends, so an input interrupted during its append is no longer lost. Freeze the turn requester and profile when the turn is constructed, route every core abort listener through one disposable listener helper, and stop the Google GenAI transport from leaving abort listeners and unhandled rejections behind.
