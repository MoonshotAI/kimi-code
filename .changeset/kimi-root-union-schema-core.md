---
"@moonshot-ai/core": patch
---

Keep the root object type on normalized Kimi tool parameter schemas, convert oneOf unions to anyOf, and keep parent types beside anyOf instead of wrapping union constraints in allOf.
