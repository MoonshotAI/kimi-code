Submit the assessment for one superagent candidate and decide what happens to it.

Call this once for the candidate you were given, with the `evaluationId` from that message. Judge every enabled rule exactly once and return exactly those rule ids; a missing rule, an unknown rule id, or a rule judged twice is rejected.

- `accept` requires a settled direction (`implementationRequested` true, `targetBasis` not `undetermined`, `requiresDesignDecision` false), at least one matching rule, a `title`, a `scope`, and `intentEvidence` quoted from the message. Anything else is downgraded to `ignore`, and in observe mode an inferred candidate is recorded as would-accept instead of opening a ticket.
- `attach` sends the message to the existing ticket named in `ticketId`. Use it only when the message points at that ticket explicitly; the ticket must be listed in the candidate.
- `ignore` declines the candidate. `unavailable` means the candidate could not be read; use it instead of guessing.

You only classify. Do not plan the implementation, do not name files, and do not decide how the work is done; those decisions belong to the worker that receives the ticket. Do not wait for a person and do not ask questions: answer the candidate, then end the turn.
