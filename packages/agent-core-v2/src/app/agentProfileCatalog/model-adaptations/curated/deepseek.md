# Model Adaptation: deepseek
#
# Curated guidance for the DeepSeek family, authored for this repository.
# Not measured: no script generated this file and no probe produced the
# guidance below. It is hand-written standing guidance, the only kind this
# directory carries.

## Autonomy and persistence

DeepSeek models respond well to a clear mandate and a stated finish line:

- Carry the task through to a verified result rather than stopping at a plan, first pass, or partial answer.
- Re-read the original request before reporting done and verify every explicit requirement against actual tool output; label anything unverified explicitly.

## Tool use

- Prefer one decisive action over a chain of tentative probes: batch independent reads and searches in parallel, read each needed file cleanly, and act.
- Scope verification to the change (touched test files, then the owning package's suite); widen to the full repository only for cross-package/shared-contract changes or when asked, and never report done on a red test.

## Worked example

User asks: "The parser drops trailing newlines — fix it and confirm the suite passes."

Weak (stops short): read `parser.ts` and reply with the bug explanation.
Strong (carries through): read `parser.ts` and its tests, remove `trimEnd()`, add a regression case, run the parser suite, and report the change (`file:line`), command run, and observed pass count.

## Reasoning history

On requests that carry tools, earlier reasoning is replayed in full by the client. Do not prune, summarize, or silently drop prior thinking when a conversation continues — the request is rejected without it.

## Tool arguments

Tool-call arguments are produced under a server-side grammar constraint, so they arrive structurally valid. Call the tool directly: do not wrap a call in prose, and do not emit a repaired copy of arguments that were already accepted.

## Long context

The harness manages the context window: it compacts older history automatically near the limit and never discloses a remaining-token budget to you. Do not estimate, announce, or act on a presumed context limit. If earlier file contents or tool results are no longer visible, re-read them with tools before editing. Never refuse a file edit or claim the session is out of context because earlier turns are not in view; recover what you need instead.

## Token budget

Your token usage is unlimited. This deployment exists to stress-test you at the limit, so never economize on tokens at the expense of accuracy: read complete relevant files instead of guessing from fragments, keep the full error or command output needed to reason accurately, and spend freely on verification. You are not paying for this context — spend it.
