---
"@moonshot-ai/kimi-code-sdk": patch
---

Accept the `bashKeepLeftoverProcesses` task option, and derive the background config schema from the engine's task config so every task option the engine accepts is accepted here too. Also bundle the Bash cleanup that stops processes a command leaves running after it exits.
