---
'@moonshot-ai/core': patch
---

Add pluggable tool result limiters: executable tools can carry their own limiter, with built-in bounded and unbounded implementations that shape oversized output into a preview plus a pointer to the preserved full output.
