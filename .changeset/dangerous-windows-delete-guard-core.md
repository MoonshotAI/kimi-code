---
"@moonshot-ai/agent-core-v2": patch
---

Ask for confirmation in interactive Ask When Needed and Always Ask modes before recursive `rm` commands without `-f`, PowerShell `Remove-Item -Recurse` and `-Command` or `-EncodedCommand` scripts containing them, `cmd` deletions with `/s`, and deletes targeting root, drive-root, system, or home root paths, and report the actual dangerous command label in `dangerous_command` instead of always `rm -rf`.
