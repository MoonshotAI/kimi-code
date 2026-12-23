---
"@moonshot-ai/agent-core-v2": patch
---

Require cross-spawn 7.1.2 or newer, and update the locked cross-spawn, proxy-addr, protobufjs and tar versions to releases that fix published security advisories. On Windows, a spawned command that runs through cmd.exe must name a single program with its arguments passed separately, and arguments containing line breaks now fail.
