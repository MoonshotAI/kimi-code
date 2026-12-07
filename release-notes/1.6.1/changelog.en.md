### Bug Fixes

- Fix turns aborting on invalid tool arguments instead of returning failed tool results.
- Fix HTTP 400 errors from MCP or custom tools with incomplete parameter schemas.
- Preserve custom fields from OpenAI-compatible providers to fix HTTP 400 errors after tool calls.
