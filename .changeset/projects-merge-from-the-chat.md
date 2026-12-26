---
"@moonshot-ai/agent-core-v2": minor
"@moonshot-ai/kap-server": minor
---

The main chat of a Tower Project asks what should happen with finished work and does it: with the new tool MergeThreads it adds the work to the user's branch on this computer, when the user says or clicks so. When the user said it in advance or in the project's Instructions, it adds the work without asking again, if auto-review is on and confirms it; otherwise it asks. After a conflict the approval stands, and the work is added by itself once the sub-session has solved it, unless other work came in. The merge preview says which work is finished, which has a pull request and which is about to be added, and work with an open pull request is not merged locally. WrapUp takes a list of items to tick.
