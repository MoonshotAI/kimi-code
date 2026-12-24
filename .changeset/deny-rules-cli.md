---
"@moonshot-ai/kimi-code": patch
---

`deny` and `ask` permission rules now cover hidden files and symbolic links, so `Write(**)` also covers folders such as `.github`. Files that a `Read` rule denies no longer appear in search results. `Bash` commands can still read them.
