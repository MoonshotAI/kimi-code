---
"@moonshot-ai/agent-core-v2": patch
---

Permission rules that deny or ask now match names starting with a dot and the real path behind symbolic links, and files covered by `Read` or `Glob` deny rules are left out of search results. Allow rules never match more than before, and an allow rule with an exception such as `!secrets/**` no longer allows dotfiles inside the exception.
