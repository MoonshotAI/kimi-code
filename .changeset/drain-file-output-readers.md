---
"@moonshot-ai/core": patch
---

Hand off closing file writers through the same write queue and deliver final file bytes to readers whose initial offset arrives after close.
