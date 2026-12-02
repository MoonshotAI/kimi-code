Enter spec mode to author a persisted spec contract in the repository before coding (unlike throwaway session plans in plan mode). Use when the user asks for a spec or when a large change warrants upfront sign-off on requirements, design, and tasks.

## Workflow & rules

1. Investigate with read-only tools (`Read`, `Grep`, `Glob`); use `Bash` only when needed.
2. Write `requirements.md` (goal, audience, boundaries, explicit out-of-scope — never invent unrequested requirements; ask open questions that materially change design first).
3. Write `design.md` (files, functions, contracts, constraints, rejected trade-offs; reference `AGENTS.md`/`DEVELOP.md` rather than copying global rules).
4. Write `tasks.md` (small, verifiable tasks with concrete, runnable acceptance criteria — e.g., `"returns 409 when email exists"`, never vague `"handles errors"`).
5. Call `ExitSpecMode` for approval.

## Constraints

- Writes are restricted to the spec directory until approved; do not create `progress.md` during spec authoring unless the spec or user explicitly asks for it.
- Plan, spec, swarm, and tower modes are mutually exclusive; entering spec mode automatically exits whichever other mode was active and reports it.
