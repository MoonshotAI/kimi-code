---
"@moonshot-ai/agent-core-v2": patch
"@moonshot-ai/core": patch
"@moonshot-ai/kap-server": patch
---

Attach local Bash child processes directly to the task output.log file descriptor instead of piping output through the parent process. Foreground commands stream live output by tailing the file with contiguous byte offsets, detached tasks read bounded slices from disk, and the 16 MiB pipe-relay kill limit is replaced by a 5 GiB output file size guard.
