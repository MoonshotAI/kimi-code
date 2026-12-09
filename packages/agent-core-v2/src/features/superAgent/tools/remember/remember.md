Record a durable constraint or correction for the superagent's workers.

Use this when the person states a rule that must keep applying across tasks or turns: a correction of an earlier instruction, a constraint on scope or behavior, or a question the coordinator is still waiting to resolve. Do not record task narration, progress, or facts that only one ticket needs.

The entry is injected into every matching worker assignment and resume. `scope` is `global` for every ticket, `ticket` for one ticket (pass `ticketId`), `thread` for every ticket subscribed to one thread (pass `threadKey`), or `space` for every ticket in one workline (pass `spaceId`). Set `replaces` to the id of an entry this one supersedes; set `expiresAt` to a Unix millisecond time when the entry should stop applying. Use `SuperAgentRead` to see the active entries.
