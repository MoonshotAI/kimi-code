Send one message back to the person on the ticket thread. The ticket id is bound to this session.

Use it sparingly, because every message costs the person attention:

- `acknowledgement`: confirm receipt once, when the work will take long enough that silence would look like failure. Do not send another acknowledgement for the same ticket.
- `answer`: answer something the person asked on the thread without changing the state of the work.
- `result`: deliver the outcome they can use, with the path, the branch, or the way to verify it.

The message is delivered asynchronously; the call returning does not mean the person has seen it. Do not repeat the same text: a second identical message is noise, and the ticket's final report already reaches the person through `SuperAgentReport`.
