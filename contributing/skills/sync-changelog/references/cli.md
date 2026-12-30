# Published CLI changelog

Copy a released CLI version from the upstream changelog into the two docs changelogs. Run this only after the version is on npm. Before the release PR merges, the upstream file does not have the version block yet.

- `apps/kimi-code/CHANGELOG.md` is the only upstream source. Changesets generates it. Never edit it.
- `docs/en/release-notes/changelog.md` is the source of truth for the docs.
- `docs/zh/release-notes/changelog.md` is translated from the English page.

## 1. Prepare

Confirm that the version is on npm (`npm view @moonshot-ai/kimi-code versions --json`) and at the top of the upstream changelog. If not, stop and confirm with the user.

Work on `docs/changelog-sync-<newest-version>`, created from an up-to-date `main`. If the branch already exists, stop and confirm with the user.

Sync every upstream version above the latest one on the English page, newest first.

## 2. Read the entries

Run `node scripts/read-changelog-entries.mjs apps/kimi-code/CHANGELOG.md <version>` for each version. It returns one array item per entry, without PR links, commit hashes and credits.

Drop the parts of an entry that CLI and web users cannot notice: how the SDK exposes a capability, provider and wire-format mechanics, fields of hook payloads. Keep the effect and any limit users must follow. For example, keep that a new `SessionEnd` hook exists and how to configure it, and drop what its payload reports when a session is archived.

Do not copy real internal endpoints, key names, account names or service names. Use placeholders such as `example.com` or `YOUR_API_KEY`.

## 3. Choose the entries

Keep only what users can notice, however many entries the version has. An entry stays when both answers are yes:

- After reading it, would a user do something or expect something different?
- Is the changelog the only place that tells them? An entry is not needed when the product itself shows the information at the moment of need, for example in a card or a prompt. A settings item or a command that waits to be found does not count.

In practice:

- `Features`: keep, unless the feature only works behind an experimental flag.
- `Polish`: keep a change to something users already rely on, or something they may want to turn off.
- `Bug Fixes`: keep a fix that changes how something works from now on. A fixed crash or refusal needs no announcement, because users see that it works again.

Fold everything else into one last bullet that matches what was folded:

- Only fixes, under `Bug Fixes`: `Fix several known issues.` (`修复了一些已知问题。`)
- Fixes and other changes, under `Bug Fixes`: `Fix several known issues and make various refinements.` (`修复了一些已知问题，并做了若干细节优化。`)
- No fixes, under `Polish`: `Make several refinements and internal improvements.` (`做了若干细节优化和内部改进。`)

End that bullet with ``See the [changelog on GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md) for more technical entries.`` (``更详细的变更记录见 [GitHub](https://github.com/MoonshotAI/kimi-code/blob/main/apps/kimi-code/CHANGELOG.md)。``). Do not call the upstream list complete, because changes without a changeset are not in it.

Merge small changes to the same surface, and three or more fixes of the same kind. For example, three fixes for the Bash and Edit tool cards become "Fix several TUI tool cards jumping, flickering, or collapsing in height when results stream in." Leave a broad or clearly different fix on its own.

When one entry adds a web feature and another adds the server endpoints it needs, keep only the web entry. Keep the endpoint entry when users can call it on their own.

## 4. Classify and order

- `Features` (`新功能`): users can do something they could not do before.
- `Polish` (`优化`): something that already existed works better. A changed default usually belongs here. `Add` in the entry does not make it a feature.
- `Bug Fixes` (`修复`): something that was broken works again.

Keep this section order and leave out empty sections. If an entry is unclear, read its PR with `gh pr view <number>`. If it is still unclear, ask the reviewer.

Within a section, put what matters to most users first. You may reword an entry, but do not change its facts. Leave the sections of older versions as they are.

## 5. Write the English page

Insert the new versions after the header paragraph. The heading is `## <version> (YYYY-MM-DD)`, with the commit date of the release tag:

```bash
git log -1 --format=%cs "@moonshot-ai/kimi-code@<version>"
```

If the tag is missing, stop and confirm with the user. Do not guess a date.

An entry may end with a link to the docs page. Use a relative path, because the docs build and the documentation test check it and nothing checks an absolute URL. For a configuration key, put the code style inside the brackets: ``[`loop_control`](../configuration/config-files.md#loop-control)``. Backticks around the whole link show it as raw text.

## 6. Translate into Chinese

Translate only the new English entries, following [translate-docs](../../translate-docs/SKILL.md). Use full-width parentheses around the date: `## 0.2.0（2026-05-26）`. `scripts/checks/documentation.test.mjs` checks that both pages have the same versions, dates, sections and number of entries.

Write each entry the way a Chinese changelog would, not word for word:

- One entry, one sentence. Say what users get.
  - Bad: `通过缓存已渲染消息行，使终端在长篇对话中保持响应。`
  - Better: `缓存已渲染消息行，提升长对话下终端的响应速度。`
- Be specific.
  - Bad: `插件现在可以在其清单中声明 hooks。`
  - Better: `插件现支持在 kimi.plugin.json 中声明生命周期 hooks。`
- Keep command names, flags, file names, environment variables and configuration keys as they are.

## 7. Verify

Read the diff of both pages. Check each date against its tag and that the most valuable entries come first. Then run:

```bash
node --test scripts/checks/documentation.test.mjs
pnpm -C docs run build
```

## 8. Review and publish

Before committing, ask the user whether they want to review. Show the diff and list every folded entry and every entry you were unsure about. Do not commit, push or open a PR until the user agrees.

Then commit the two changelog pages on the docs branch and open a PR with the repository template. Include the version range and the verification result. A docs-only sync needs no changeset. If an upstream entry is wrong, correct it in a future changeset.
