---
'@moonshot-ai/kimi-code': patch
'kimi-code-app': patch
'kimi-code': patch
---

Send pasted, attached, and tool-returned images to file-upload models without byte pre-compression (uploads grow larger; `[image] max_edge_px` still caps resolution), and compress all images sent inline to `[image] read_byte_budget` (default 500 KB, down from up to 3.75–5 MB for pasted, attached, MCP, and plain `region` images; raise `[image] read_byte_budget` or use `full_resolution: true` to keep higher inline fidelity). Originals are stored in session `media/`; the separate `media-originals/` directory is no longer written.
