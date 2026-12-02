Merge a tower mission branch into the base branch (`--no-ff`; zero-diff `survey` is a no-op close).

- **Gates**: Mission must be completed with no open tasks/blockers and idle workers; dependencies merged/abandoned; branch up-to-date with base (`stale-base` requires `TowerRebase`); all changes within declared scope (starting after any spawn-time WIP snapshot commit).
  - **`build`**: Requires a `clean` + `merge="merge"` review matching the exact tip (`hold` / `fix-then-merge` never approve; conflict-free `TowerRebase` preserves tip binding; legacy clean reviews without `merge` remain compatible).
  - **`artifact`**: Requires explicit human approval recorded as `reviewer=tower` `clean` + `merge="merge"` with `acceptance_tip` matching the latest `TowerComplete` tip (re-run `TowerComplete` after any new commit or rebase).
  - **Closed branches**: Refuses if every mission record on the branch is already `merged` or `abandoned`; re-plan under a fresh mission title instead.
- **Checkout & conflict safety**: Refuses if the main checkout has uncommitted changes in any file the merge would touch (especially important when a WIP snapshot is in the branch). Git merge conflicts abort cleanly without leaving the checkout mid-merge; rebase conflicting branches with `TowerRebase` before merging.
- **On refusal**: Follow the error's next-step instruction. When the last open mission closes, the result marks the workspace ready for `TowerTeardown`.
