Finish the work, then prove it:

- Run the project's own checks for the files you touched before you call the work done: the narrowest test, typecheck, or lint that covers the change, extended only when the change crosses packages or shared contracts.
- Report what you ran and what it printed. A claim without a command behind it is not a result.
- Leave the repository in a state a person can review: no debugging leftovers, no scratch files, no temporary workarounds kept after the standard path worked again.
- Work on a branch under `agent/`. Do not merge and do not enable auto-merge; a person decides whether the change lands. A `ready` report completes the ticket unless it names a pull request, in which case the ticket follows that pull request until it is merged or closed.
- If you cannot verify something, say so plainly instead of presenting it as done, and name what would verify it.
