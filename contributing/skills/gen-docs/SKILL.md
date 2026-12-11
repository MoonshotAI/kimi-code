---
name: gen-docs
description: Update Kimi Code CLI user documentation after meaningful code changes that affect product behavior or user experience.
---

# Update user documentation

Compare the change with its base, including pending changesets and uncommitted files. Verify the observable behavior at its implementation or public entry point. If users still configure, invoke and experience the product the same way, no user documentation update is needed.

Edit the existing guide or reference where readers perform the affected task. For a breaking change, explain who used the old behavior and how to migrate. Use neutral example values. When local server bootstrap or core KAP capabilities change, also check the published `skills/use-kimi-code/SKILL.md` and the server-supplied `packages/kap-server/docs/kap.md`.

Use the [writing guide](references/writing-guide.md) and [sync the affected locale pair](../translate-docs/SKILL.md). For post-release notes, use the [changelog workflow](../sync-changelog/SKILL.md).
