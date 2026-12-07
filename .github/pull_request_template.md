<!--
Thank you for your contribution to Kimi Code!
External PRs are accepted for approved bug fixes only: link an issue that a maintainer has approved (an `/approve` comment). External feature PRs are not accepted.
外部 PR 仅接受获批准的 bug 修复：请链接维护者已批准（`/approve` 评论）的 issue；不接受外部 feature PR。

See https://github.com/MoonshotAI/kimi-code/blob/main/CONTRIBUTING.md for more.
-->

<!-- If any UI or user-visible output changes, start with a "Screenshots / Recordings" section here:
     first a list of every screen the diff touches, each mapped to a screenshot, another image,
     or "no visual change" with a reason; then the images. For a feature that spans 4+ screens,
     a 20–30 s walkthrough recording plus one numbered overview grid. -->

## Requirement or Bug

<!-- If there's an issue, write Resolve #(issue_number) and add one sentence of context.
     Otherwise, in 2–3 plain sentences: who hits what problem, and what this PR makes possible. -->

## Root Cause

<!-- Bug PRs only; write N/A for feature PRs. Reproduction steps (or "See linked issue"),
     the root cause, and whether this is a fundamental fix or a workaround. -->

## Tests

<!-- Required for bug and feature PRs. Pick each layer with "测试放哪层" in tests/AGENTS.md.
     One row per test or guard; for a bug, the primary guard first.
     | Role (primary guard, extra guard, acceptance, variant) | Rule row (for example S3, L1, A1) | Where (test file and title, rule, or checklist entry) | Evidence |
     Evidence for a bug guard: the command you ran with the fix reverted and the failing lines,
     or why no runnable proof exists. Evidence for a feature test: the command you ran and its result. -->

## Code Changes

<!-- Help the reviewer understand the change without reading the diff.
     For changes that span modules, introduce new concepts, or replace an old path, start with the
     core idea and a diagram of the resulting structure, then the key decisions and where to start reading.
     End with the line distribution from `git diff -M --numstat`: by category (core logic /
     edge-case handling / tests / generated files and docs) and by file, largest first,
     plus the simpler approach you considered, if any. -->

## Behavior Changes and Affected Users

<!-- List every observable behavior this PR changes, one row each, including new or changed
     warnings, prompts, dialogs and stderr output, behavior whose branch conditions moved,
     and prompt-text edits sentence by sentence.
     | Behavior | Before | After | Who relies on the old behavior | Escape hatch |
     Name affected users concretely; see .agents/skills/review-pr/users.md.
     Write "None" with evidence if nothing observable changes.
     If packages/kap-server/schema/contract.txt changed, add its diff and the breaking /
     unclassified / non-breaking counts under "KAP protocol". -->

## Performance

<!-- "None" with one reason, or: which hot path changes, the expected CPU / memory / disk cost,
     and before/after numbers from an existing benchmark when one covers the path.
     If requests to the model change, say whether the next request still extends the cached prefix,
     and name every intended break and its expectCacheBreak. -->

## How This Was Verified

<!-- First prove the PR does what "Requirement or Bug" says, one row per claimed effect:
     | Effect | Evidence | How to reproduce |
     Evidence from real runs on this branch: a bug guard that is red without the fix (point to its
     row under Tests), before/after output or screenshots, before/after numbers, or an experiment
     for docs and prompts. Paste the key lines, not "verified"; full output in a <details> block.
     Then list the commands you actually ran and what each reported (exit code, passed and failed counts).
     For each check you did not run, write "Not verified", why, and the risk; never report an existing
     failure as a pass. If the change touches paths, subprocesses, shells or terminal input, name the
     platforms you checked and how. -->

## Development Notes

<!-- Optional; delete if empty. What the diff does not show: approaches tried and dropped,
     facts confirmed while investigating, experiment results, constraints agreed on, open questions.
     Public repo: no local paths, internal links or names, credentials, real user data, or people's names. -->

## Checklist

- [ ] I have read the [CONTRIBUTING](https://github.com/MoonshotAI/kimi-code/blob/main/CONTRIBUTING.md) document.
- [ ] I have linked a related issue (external PRs: issue must have a maintainer's `/approve`).
- [ ] I have added tests that prove my feature works.
- [ ] The behavior-change table above is complete, and every removed behavior or flipped default is named in the changeset and either has an escape hatch or was explicitly approved by a maintainer in this PR.
- [ ] Ran `gen-changesets` skill, or this PR needs no changeset.
- [ ] Ran `gen-docs` skill, or this PR needs no doc update.
