---
name: translate-docs
description: Translate and sync bilingual user documentation between docs/zh/ and docs/en/ following the source-of-truth rules in docs/AGENTS.md.
---

# Translate paired pages

Find changed pages in the branch diff and working tree. Follow the [locale and terminology rules](../../../docs/AGENTS.md). Start with the edited locale and correct unclear source text before translating it. For published changelog entries, use the [release workflow](../sync-changelog/SKILL.md).

Keep command names, flags, paths and configuration keys literal. Preserve qualifications and user actions in both languages. Verify examples against the implementation and link targets against the destination locale. Use neutral placeholders for public examples.

Follow the [writing guide](../gen-docs/references/writing-guide.md) for Chinese callout labels, structure and tone. Rewrite sentences in natural target-language phrasing instead of translating word for word; keep facts, qualifications and steps aligned with the source. Read both pages side by side, then run `node --test scripts/checks/documentation.test.mjs` and `pnpm -C docs run build`.
