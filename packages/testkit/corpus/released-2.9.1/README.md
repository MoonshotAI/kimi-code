# Released conversation fixture

The npm distribution of @moonshot-ai/kimi-code@2.9.1 wrote this session. The package integrity in manifest.json comes from its registry entry and matched the downloaded package.

`pnpm qa:capture-released 2.9.1 --interactive` installed the release without install scripts and started its KAP server in an isolated test home with a loopback provider.

The server created a titled session, completed one user turn, and shut down normally. Its persisted state includes the title and last prompt used by session lists, and the wire retains the original question and reply.

`expected/last-sent.json` holds the messages, without the system prompt, of the last main request @moonshot-ai/kimi-code@2.9.1 sent, exactly as sent: by then @moonshot-ai/kimi-code@2.9.1 had restored everything before the goal from disk. `expected/first-sent.json` holds the same messages, each in the first form @moonshot-ai/kimi-code@2.9.1 sent it, matched by tool call id, by the ids of its calls, or by identical text. The two differ where @moonshot-ai/kimi-code@2.9.1 sent a restored message differently from how it first sent it. `expected/turns.json` holds the turns @moonshot-ai/kimi-code@2.9.1 itself returned from its KAP server for this session. Tests require every message the current version sends for this history to match one of the two forms, and its turns to match `expected/turns.json`.

The temporary data directory, workspace and HOME paths are replaced with {{DATA_DIR}}, {{WORKSPACE}} and {{HOME}}. Each manifest digest covers the committed template bytes. A released corpus is never rewritten; capture a new writer version into its own directory.
