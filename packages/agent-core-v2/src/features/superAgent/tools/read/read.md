Read the state of a superagent ticket: its stage, mandate, assignment, latest report, attention question, and how it ended.

With no `ticketId` the call reads the ticket bound to this session. In a session that is not bound to a ticket it reports the policy version, the accept mode, ticket counts, the spaces with their open-ticket counts, and the open tickets instead.

Use it to see what a previous turn reported, to confirm the ticket is still open before acting on a handoff, or to find the attention question you are answering. It reads state only; it does not change the ticket.
