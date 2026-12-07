Use this tool when you are in spec mode and have finished writing the spec documents, and are ready for preflight review and user approval.

## How This Tool Works
- The requirements, design and tasks documents are read from the spec directory, not passed as parameters.
- Every task must have `Covers:` and `Acceptance:` with `Verify:`, `Pass:`, `Evidence:` and `Report:` fields; otherwise the tool is rejected.
- An independent draft reviewer preflights the spec before the user sees it. Blocking findings return to you; revise the spec and call this tool again.
- After preflight passes, the user reviews the documents. In auto permission mode the spec is approved without the review dialog, but preflight still runs.
- Approval freezes the three documents and starts a spec-goal run.

## When to Use
Use it only when the spec is genuinely ready to be approved. It does not verify the quality of the implementation; that is the independent verifier's job after you submit the implementation.

## What a good spec contains
- **Requirements**: the goal, who it is for, the boundaries, and what is explicitly out of scope. A requirement the user did not imply is a defect.
- **Design**: the concrete approach — real files, functions and contracts — plus the trade-offs you rejected and why.
- **Tasks**: work split small enough to finish and to check, each with `Covers:` and concrete `Verify` / `Pass` / `Evidence` / `Report` details. "Handles errors" is not a criterion; "returns 409 when the email already exists" is.
- `Report:` describes the section the independent verifier must write in the runtime-generated `verification.md`; the implementer never edits that file. The implementer records progress in `progress.md` and submits the acceptance report through `SpecSubmitForReview`.

## Multiple Approaches
If the design document leaves a genuine choice between approaches, pass them via the `options` parameter so the user can pick which one to execute. Each option must correspond to an approach the design document actually describes.

## After Approval
The spec is frozen and the spec-goal run starts. It continues automatically across turns until the independent verifier passes or the run blocks. Do not edit the frozen documents. When the run completes, write a concise final summary for the user.