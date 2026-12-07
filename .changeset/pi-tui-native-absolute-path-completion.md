---
"@moonshot-ai/pi-tui": patch
---

Path and `@` completion treat prefixes the host platform considers absolute, such as Windows drive-letter and UNC paths, as absolute, and a trailing platform separator as a directory, instead of joining them onto the base path.
