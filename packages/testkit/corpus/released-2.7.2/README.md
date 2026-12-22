# Released conversation fixture

The npm distribution of @moonshot-ai/kimi-code@2.7.2 wrote this session. The package integrity in manifest.json comes from its registry entry and matched the downloaded package.

`pnpm qa:capture-released 2.7.2 --tools` installed the release without install scripts and started its web server (`kimi web`) in an isolated test home with a loopback provider. A client created the session, sent 'Remember this greeting.' and gave the session the same text as its title, all through the REST API of the release; the server then shut down normally. The title and the last prompt are what the session lists show.

In its one turn the model called TodoList with an empty argument string and ReadMediaFile on a 1200×900 PNG, then answered. Files under `blobs/` and `media/` are the bytes the release wrote; no path in them is replaced.

The temporary data directory, workspace and HOME paths are replaced with {{DATA_DIR}}, {{WORKSPACE}} and {{HOME}}. Each manifest digest covers the committed template bytes. A released corpus is never rewritten; capture a new writer version into its own directory.
