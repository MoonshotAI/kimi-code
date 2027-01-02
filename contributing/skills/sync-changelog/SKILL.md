---
name: sync-changelog
description: Use after a release succeeds — sync apps/kimi-code/CHANGELOG.md into the docs-site changelogs (docs/en|zh/release-notes/changelog.md) on a dedicated branch, or prepare the desktop update-dialog bilingual notes in the versioned release-notes directory from apps/desktop/CHANGELOG.md.
---

# Sync changelog

For a published CLI release, use the [CLI changelog workflow](references/cli.md).

## Desktop update dialog

Read the released desktop version with `node scripts/read-changelog-entries.mjs apps/desktop/CHANGELOG.md <version>`. Draft `release-notes/<version>/changelog.en.md` and `changelog.zh.md`, then run `node scripts/check-desktop-release-notes.mjs release-notes/<version>`. It allows 1 to 10 entries, each with at most 15 English words or 40 Chinese characters. Show both drafts to the release owner and wait for approval before committing or publishing them.
