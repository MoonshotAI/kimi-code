# Released conversation fixture

The npm distribution of @moonshot-ai/kimi-code@2.7.2 wrote this session. The package integrity in manifest.json comes from its registry entry and matched the downloaded package.

`pnpm qa:capture-released 2.7.2 --interactive --no-argument-call` installed the release without install scripts and started its KAP server in an isolated test home with a loopback provider.

The server created a titled session, completed one user turn, in which the model called a tool with an empty argument string, and shut down normally. Its persisted state includes the title and last prompt used by session lists, and the wire retains the original question and reply.

The temporary data directory, workspace and HOME paths are replaced with {{DATA_DIR}}, {{WORKSPACE}} and {{HOME}}. Each manifest digest covers the committed template bytes. A released corpus is never rewritten; capture a new writer version into its own directory.
