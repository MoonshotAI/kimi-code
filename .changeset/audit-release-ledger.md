---
---

Developer tooling only, no user-visible change and no release claim. The upstream ledger could not see the release line: `--refresh` reads `upstream/main ^main`, so a commit that only ever existed on a `@moonshot-ai/kimi-code@<version>` release branch was never enumerated. `.upstream/release-ledger.tsv` now tracks those commits in the main ledger's 11-column shape plus a `tags` column, with three new entries in `scripts/upstream-ledger.mjs`:

- `--release-refresh` enumerates the union of `git log --no-merges <tag> ^upstream/main` over 2.6.0–2.8.1 (89 commits at the current tip), skips commits the main ledger already owns by sha or PR number (20), and adds a pending row for each of the remaining 69, recording every version tag that reaches it. Existing rows and tag lists are never dropped.
- `--release-verify` fails by name when a release tag commit has no row in either ledger, runs every release row's probe with the same runner-aware skip semantics as the main verify, holds `ported` rows to the shared per-commit file-completeness check, and re-runs the live probes of release commits the main ledger owns, which keeps #4875/#4905/#4922 on their probes instead of duplicating rows.
- The enumeration, tag merge, TSV read/write and coverage functions live in `scripts/lib/upstream-ledger-probes.mjs`, so the fixture test in `scripts/test/upstream-ledger-release.test.ts` drives them against a temporary repository.

The initial classification is evidence-based, not blanket: 15 release-metadata commits (changesets, CHANGELOG, package.json, dist-web) are `not-applicable` with a written reason, 1 is `ported` (its patch reverse-applies cleanly), 16 are `equivalent` with live grep/test probes, 13 are `partial` with the present and absent halves named, and 24 are `pending` with file and added-line evidence. The release ledger is not wired into CI in this change; the gate is the two commands above.
