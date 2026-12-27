---
"@moonshot-ai/agent-core-v2": patch
---

Hold session-only additional directories per session and store them in the session metadata; resume restores or replaces them, fork and move carry them over, and a stored directory that no longer exists is skipped with a warning. Project directory views now hold only the directories shared by the project.
