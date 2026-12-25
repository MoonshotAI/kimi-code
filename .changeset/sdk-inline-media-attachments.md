---
"@moonshot-ai/kimi-code-sdk": patch
---

Store inline `data:` images and videos passed to `Session.prompt`, `Session.steer`, `Session.swarm`, and `Session.promptWithSkills` as session media attachments so session journals record `kimi-file://` references instead of base64 payloads. Add `Session.readAttachment(fileId)` to read back stored attachment bytes and metadata, and re-export `mediaExtensionForMime` from the lite entry.
