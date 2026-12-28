---
"@moonshot-ai/kimi-code": patch
"kimi-code-app": patch
"kimi-code": patch
---

Ask for confirmation in Ask When Needed mode before recursive deletes such as `rm -r`, PowerShell `Remove-Item -Recurse` (including `-EncodedCommand`), and `cmd` `rd` or `del` with `/s`, as well as deletions of root, drive-root, or system folders.
