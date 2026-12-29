# Changesets

This repository uses [changesets](https://github.com/changesets/changesets) to manage npm package versions and releases.

## Package Publishing Strategy

The [changeset guide](../contributing/skills/gen-changesets/SKILL.md) defines when a change needs a changeset, which packages to list, the bump level, and the wording. Changesets reads ignored workspaces from [its configuration](config.json).

## Prerequisite: NPM Trusted Publishing (OIDC)

This repository uses npm's **Trusted Publishing** (OIDC-based) for publishing — no `NPM_TOKEN` is required.

`@moonshot-ai/kimi-code` is the only package published to npm. Its [trusted publisher](https://docs.npmjs.com/trusted-publishers) on npm uses these values:

- Organization: `MoonshotAI`
- Repository: `kimi-code`
- Workflow: `release.yml`
- Environment: leave empty

## Development Workflow

### 1. Implement the feature or fix

Complete code, tests, and documentation changes as usual. Then check the [changeset guide](../contributing/skills/gen-changesets/SKILL.md) to see whether the change needs a changeset.

### 2. Generate a changeset

From the repository root:

```sh
pnpm changeset
```

Follow the prompts to choose the packages and bump level and to write the description, using the rules in the changeset guide.

The command creates a `.changeset/*.md` file that must be committed alongside the code.

### 3. Commit the changeset

```sh
git add .changeset/
git commit -m "chore: add changeset for package release"
git push
```

Commit messages must follow Conventional Commit style.

### 4. CI generates the release PR

Changesets accumulate on `main`. Create `release/<cycle>` from the selected commit; pushes to that branch use `changesets/action@v1` to create or update its release PR. The CI workflow also runs on release branches and release PRs, but publishing does not wait for it: the release workflow runs the unit tests itself. Manual **Release** runs on a release branch execute the release pipeline directly; use the optional `sha` input to pin the exact commit.

The release PR runs:

- `node scripts/version-release.mjs`: runs `changeset version` to bump versions and update changelogs, and writes `.changeset/release-plan.json`, which publishing needs;
- Deletes the consumed `.changeset/*.md` files;
- Uses the title `ci: release packages`.

### 5. Merge the release PR

Review the version PR and CLI and desktop pre-changelog together. Once the matching version PR is merged into `release/<cycle>`, the release workflow runs the unit tests directly on that exact commit and then publishes. Ordinary pushes do not publish. The publication steps then run:

- `pnpm install --frozen-lockfile`
- unit tests on the release commit
- a build of the published package and its dependencies
- `pnpm changeset publish`

The packages are then published via npm Trusted Publishing, and a GitHub Release is created. If an intermediate release step fails, run **Release** manually on the release branch, optionally supplying the original `sha`; the same release commit is reused without reverting the branch.

VS Code uses the same approved release commit and release-workflow test gate, publishing the extension version to each marketplace that does not have it yet. It never publishes on main pushes. To retry or backfill VS Code without rerunning the full release workflow, run **Publish VS Code extension** manually (`workflow_dispatch`) on a `release/*` branch, optionally supplying the exact commit `sha` (which must already be on that release branch); packaging, VSIX verification, and the extension-host smoke test still run before publishing. The documentation workflow is dispatched on main after CLI artifacts are uploaded; its deployment result is tracked separately.

After the release, synchronize versions, changelogs, the lockfile and consumed changeset removals back to main, preserving later main work. This publishes nothing.

## References

- [Changesets documentation](https://github.com/changesets/changesets)
- [Changesets GitHub Action](https://github.com/changesets/action)
- [npm Trusted Publishing documentation](https://docs.npmjs.com/trusted-publishers)
