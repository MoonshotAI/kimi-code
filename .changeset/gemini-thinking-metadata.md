---
"@moonshot-ai/core": patch
---

Prefer declared thinking metadata over model names when encoding Google GenAI thinking: use thinking levels for `gemini-` versions 3 and above and for non-legacy models that declare non-empty supported efforts even without `xhigh`, keep `thinkingBudget` for Gemini 1.5, 2.0, and 2.5 unless `xhigh` is declared, map a declared `minimal`/`low`/`medium`/`high` off effort on effort `off`, and reject effort `off` for models that declare always-on thinking.
