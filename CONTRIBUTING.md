# Contributing to kimi-code

[中文版](CONTRIBUTING.zh-CN.md)

Thanks for taking the time to contribute! This project moves quickly, and thoughtful contributions from the community are what keep it sharp. The guide below walks you through how we work so your PR has the best chance of landing smoothly.

## Before You Start

Kimi Code already has opinions on CLI/TUI behavior, agent workflows, and public APIs. If your change shifts that direction, open an issue first so we can align before you invest time in a PR.

We hold AI-assisted contributions to the same standard as hand-written ones. **You should understand what you submit** — what changed, how it behaves at the edges, and why it fits this codebase. If you cannot explain that, the PR is not ready for review.

We only merge PRs aligned with the roadmap. Drive-by refactors without context are unlikely to land.

**External PRs are accepted for approved bug fixes only.** Open an issue first and wait for a maintainer to approve it with an `/approve` comment, then link that issue in your PR. PRs without an approved linked issue may be closed without review; once the issue is approved, ask a maintainer to reopen your PR.

**Discuss first** — open an issue before coding:

- Bug fixes, including small or typo-level ones: open a bug issue and wait for a maintainer's `/approve` before opening the PR
- New features or user-visible behavior changes (regardless of size): external feature PRs are not accepted — features are discussed and decided in issues, and accepted features are implemented by the team or by explicit maintainer invitation
- Refactors or other changes larger than ~100 lines
- Public API or compatibility changes

## Project Layout

Run `pnpm -r list --depth -1` to list workspace packages and their directories.

## Development Setup

Prerequisites: Node.js >= 24.16.0, pnpm 10.33.0, Git.

```sh
git clone https://github.com/MoonshotAI/kimi-code.git
cd kimi-code
pnpm install
```

Useful scripts:

- `pnpm dev:cli` — run the CLI in dev mode
- `pnpm test` — run tests (vitest)
- `pnpm typecheck` — TypeScript check (note: builds packages first)
- `pnpm lint` — oxlint and the other repository checks. It runs them all and lists the failed ones at the end
- `pnpm lint:fix` — apply oxlint auto-fixes; some of them change behavior (for example removing an `await` changes when the following code runs), so review the diff
- `pnpm build` — build all packages

## Commit Convention

All commits and PR titles must follow [Conventional Commits](https://www.conventionalcommits.org/).

| Type     | Use for                                     | Example                                   |
|----------|---------------------------------------------|-------------------------------------------|
| feat     | A new feature                               | feat(agent-core-v2): add tool dedup       |
| fix      | A bug fix                                   | fix(tui): correct status bar alignment    |
| docs     | Documentation only                          | docs: clarify install instructions        |
| chore    | Tooling / housekeeping                      | chore: bump dependencies                  |
| refactor | Internal refactor without behavior change   | refactor(agent-core-v2): extract retry helper |
| test     | Adding or improving tests                   | test(agent-core-v2): cover skill resolver |
| ci       | CI / build pipeline changes                 | ci: cache pnpm store                      |
| build    | Build system / artifact changes             | build(native): add win32-arm64 target     |
| perf     | Performance improvement                     | perf(session): batch event flushes        |
| style    | Formatting only (no logic)                  | style(tui): fix indentation in the footer |
| revert   | Undo an earlier commit                      | revert: remove experimental auto review   |

The `pr-title-checker` workflow checks PR titles and fails on one that does not conform.

## Changesets

This repo uses [changesets](https://github.com/changesets/changesets) to manage versioning and releases.

- A change that users of the CLI/TUI, desktop app, `kimi web`, or VS Code extension can perceive **must** include a product changeset, written from the user's side. This includes changes made in `packages/`.
- Changes that users cannot perceive need no product changeset. Changesets for the libraries in `packages/` are optional.
- Generate one with `pnpm changeset` and follow the prompts (which packages are touched, which bump level).
- For package selection, bump levels, and wording, see the [changeset skill](contributing/skills/gen-changesets/SKILL.md). To use a [contributor skill](contributing/skills/) in a chat, give the agent the path to its `SKILL.md`.

## Pull Requests

Every PR opens with the [PR template](.github/pull_request_template.md). On every non-draft PR, CI runs `pnpm lint`, type checks, and the tests of the packages the change reaches. Some slow tests run only after merge, unless the PR changes what they guard. See the [test guide](tests/AGENTS.md) for which layer a test belongs in. Update user-facing docs in `docs/` when behavior changes — use the [gen-docs skill](contributing/skills/gen-docs/SKILL.md) when working with coding agents.

## Code Style

- TypeScript across the codebase.
- Linting via `oxlint` (config in `.oxlintrc.json`).
- No formatter is enforced yet.
- Follow existing local patterns when the lint rules do not cover a style choice.

## Reporting Security Issues

Found a security issue? Please see [SECURITY.md](SECURITY.md) instead of opening a public issue.

## License

By contributing to this repository, you agree that your contributions will be licensed under the [MIT License](LICENSE).
