---
'@moonshot-ai/core': patch
---

Read append-only JSONL logs by scanning newline bytes within each chunk so single-line records of tens of megabytes are decoded once in linear time.
