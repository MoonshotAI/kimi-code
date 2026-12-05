# Released conversation fixture

The npm distribution of @moonshot-ai/kimi-code@2.7.3 wrote this session. The package integrity in manifest.json comes from its registry entry and matched the downloaded package.

`pnpm qa:capture-released 2.7.3` installed the package without install scripts and drove its dist/main.mjs in an `old-workspace` workspace, with a temporary HOME, a separate KIMI_CODE_HOME, TZ=UTC and a loopback testkit provider. The first `-p` run created the session; every later step used the same session:

- `kimi -S {id} -p 'Read a.log.'` (exit code 0)
- `POST /api/v1/sessions/{id}:compact` on its own KAP server (`kimi web`), waiting until the compaction completed
- `kimi -S {id} -p 'Write a note, check the workspace, edit the note and track the work.'` (exit code 0)
- `kimi -S {id} -p 'Try the provider again.'` (exit code 1)
- `kimi -S {id} -p 'Ask a helper to summarise the note.'` (exit code 0)
- `kimi -S {id} -p '/goal Review the note.'` (exit code 0)

The provider read a small log, the session was compacted, and then the provider wrote and edited a file, ran a command, updated the todo list, rejected one request with HTTP 401, ran a subagent and completed a goal. The whole session directory except presence files and diagnostic logs was kept, with the project registry and session index.

`expected/last-sent.json` holds the messages, without the system prompt, of the last main request @moonshot-ai/kimi-code@2.7.3 sent, exactly as sent: by then @moonshot-ai/kimi-code@2.7.3 had restored everything before the goal from disk. `expected/first-sent.json` holds the same messages, each in the first form @moonshot-ai/kimi-code@2.7.3 sent it, matched by tool call id, by the ids of its calls, or by identical text. The two differ where @moonshot-ai/kimi-code@2.7.3 sent a restored message differently from how it first sent it. `expected/turns.json` holds the turns @moonshot-ai/kimi-code@2.7.3 itself returned from its KAP server for this session. Tests require every message the current version sends for this history to match one of the two forms, and its turns to match `expected/turns.json`.

The temporary data directory, workspace and HOME paths are replaced with {{DATA_DIR}}, {{WORKSPACE}} and {{HOME}}. Each manifest digest covers the committed template bytes. A released corpus is never rewritten; capture a new writer version into its own directory.
