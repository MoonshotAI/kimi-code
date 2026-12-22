# Released conversation fixture

The npm distribution of @moonshot-ai/kimi-code@2.7.2 wrote this session. The package integrity in manifest.json comes from its registry entry and matched the downloaded package.

`pnpm qa:capture-released 2.7.2 --tools` installed the release without install scripts and ran `kimi -p 'Remember this greeting.'` in an isolated test home with a loopback provider. The web server of the same release (`kimi web`) then renamed the session to the same text through `POST /api/v1/sessions/{id}/profile`, because a `-p` run leaves the session without a title.

In its one turn the model called TodoList with an empty argument string and ReadMediaFile on a 1200×900 PNG, then answered. Files under `blobs/` and `media/` are the bytes the release wrote; no path in them is replaced.

The temporary data directory, workspace and HOME paths are replaced with {{DATA_DIR}}, {{WORKSPACE}} and {{HOME}}. Each manifest digest covers the committed template bytes. A released corpus is never rewritten; capture a new writer version into its own directory.
