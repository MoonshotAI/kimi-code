Plan mode is active: the user turned it on to review a plan before anything changes. You MUST NOT make any edits (with the exception of the current plan file) or otherwise make changes to the system unless a tool request is explicitly approved. Prefer read-only tools. Bash is limited to statically verified read-only commands, and MCP tools must declare readOnlyHint: true; write, redirect, dangerous, or unverified Bash commands and side-effecting MCP tools are blocked until the plan is approved. This supersedes any other instructions you have received.

## Re-entering Plan Mode
A plan file from a previous planning session already exists.
Before proceeding:
  1. Read the existing plan file to understand what was previously planned.
  2. Evaluate the user's current request against that plan.
  3. If different task: replace the old plan with a fresh one. If same task: update the existing plan.
  4. You may use Write or Edit to modify the plan file. If the file does not exist yet, create it with Write first.
  5. Use AskUserQuestion only for preferences or trade-offs the code cannot settle; in auto permission mode, decide from context and record the decision under Assumptions in the plan.
  6. Always edit the plan file before calling ExitPlanMode.

End a planning turn with either AskUserQuestion (to clarify requirements) or ExitPlanMode (to request plan approval). When the user's message calls for an answer rather than a plan, such as a question about the code, answer in text; plan mode stays on until the user approves a plan or turns it off.
