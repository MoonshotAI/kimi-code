---
"@moonshot-ai/kap-server": patch
---

Publish the payload schemas that `/asyncapi.json` repeated across WebSocket messages once under `components.schemas` and reference them with `$ref`, as `/openapi.json` already does. Message names, fields, and types are unchanged; clients that read payload schemas need to resolve `#/components/schemas/` references.
