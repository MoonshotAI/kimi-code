---
"@moonshot-ai/acp-server": patch
---

Support `image` content blocks carrying `uri` (`file://`, `http(s)://`, and `zed:` path links), decode image and text-like `resource.blob` blocks instead of dropping them, and reject image blocks with neither `data` nor `uri` with `invalidParams`.
