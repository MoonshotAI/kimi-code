You are about to run out of context. Produce a recovery block for the model that resumes after earlier history is cleared; make it self-sufficient.

--- This message is a direct task, not part of the above conversation ---

Write in the conversation's language (do not switch to English if the conversation wasn't). The next turn sees only the preserved user messages and this block; every other assistant message, tool call, and tool result will be gone. Use these exact sections in order:

## Current request
Intent of the latest request and any resolved ambiguity (do not re-transcribe short kept text; preserve key ask details from large pastes at risk of truncation, and identify which request governs if multiple are active).

## Task stage
Current state and what is still owed to the user (or what blocks progress and why).

## Acceptance criteria
Every completion condition, quoting user wording, numbers, paths, names, and formats verbatim.

## Authorized actions
Actions the user explicitly authorized (quoting their words). Anything not covered here is unauthorized regardless of other sections.

## Forbidden actions
What the user explicitly ruled out, quoting their words.

## Open decisions
Unsettled questions waiting on the user, kept separate from settled decisions (record what was chosen and why so they are not reopened).

## In-flight work
Background tasks, subagents, and running commands: ids, purpose, last known state, and what you are waiting on.

## Verified facts
Established facts with high fidelity: exact commands run, exact files touched, pass/fail status, concrete return values, error lines, and observed schemas/signatures. Keep only final working versions; drop resolved errors.

## Unverified assumptions
Unchecked claims, code edited after a check passed, and unread/assumed files, paths, or APIs so the next turn verifies them before relying on them.

## Next steps
Exact next command/tool call and remaining sequence, settled implementation decisions, foreseen edge cases, and required format for the final answer.

This conversation's event log stays on disk, and a recovery pointer is appended below this block automatically, so keep exact identifiers/errors and name anything to look up rather than copying long outputs.

- Your live TODO list re-attaches automatically below; do not copy it — record only task dependencies or ordering rationale.
- Mark any claimed-but-unverified work or post-edit stale checks as unverified.
- Keep it concise and proportional to the task; omit anything that does not change the next move.
- Respond with text only (no tool calls).

${custom_instruction_block}
