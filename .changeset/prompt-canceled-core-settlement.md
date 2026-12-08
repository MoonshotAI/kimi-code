---
'@moonshot-ai/agent-core-v2': patch
---

Settle prompt cancellation from core prompt.canceled events, clear turn-bound prompt bookkeeping so retracted turn ids can be reused, and route skill-activation and interruption-reminder cleanup through turn-cancel dispatch hooks.
