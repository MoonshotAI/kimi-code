Report the state of the ticket you are working on. The ticket id is bound to this session; you never pass it.

Report when the state changes, not on a schedule:

- `progress`: work continues in this turn. Use it to record a decision or a milestone that a person reading the ticket later needs.
- `waiting`: this turn ends but the ticket stays open and the next message resumes it. Use it when the work genuinely depends on a later event, not when you simply ran out of turn.
- `ready`: the work is complete and a person should review it. Name the branch in the summary. This completes the ticket unless you name a pull request: pass its number in `pullRequest` and the ticket stays open, following that pull request until it is merged or closed.
- `blocked` and `failed`: the work cannot continue. Both require exactly one concrete `question` — the decision or the missing fact that stops you, phrased so a single answer unblocks the work. `blocked` means an external decision is missing; `failed` means the attempt itself failed.
- `dropped`: the request does not belong to this ticket. State why in the summary and prefer `SuperAgentHandback` when the whole ticket is out of scope.

Report what you changed and how you verified it: file paths, commands run, and their results. Do not claim a state you have not reached, and do not report `ready` for a partial result, an unverified change, or a plan.
