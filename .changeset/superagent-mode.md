---
"@moonshot-ai/kimi-code": minor
---

Add the experimental SuperAgent mode: start `kimi web` with `[experimental] superagent = true` (or `KIMI_CODE_EXPERIMENTAL_SUPERAGENT=1`) to turn external events into durable tickets that work in their own sessions and worktrees, then manage them with the `/superagent` command and panel. A `ready` report completes a ticket unless it names a pull request, in which case the ticket follows that pull request; the router can attach a message to an existing ticket and stop one when a person asks. `kimi superagent status` exits 3 and lists what setup is still missing, and an agent-driven setup guide walks through configuring sources, the allowlist, and the accept mode. Two low-risk proactive rules ship enabled and, with the default `observe` mode, only record would-accept until you switch to `auto`; set `rules = []` to start from none.
