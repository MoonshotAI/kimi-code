# Released conversation fixture

The npm distribution of @moonshot-ai/kimi-code@0.42.0 wrote this session. The package integrity in manifest.json comes from its registry entry and matched the downloaded package.

`pnpm qa:capture-released 0.42.0 --undo-and-steer` installed the release without install scripts and started its web server (`kimi web`) in an isolated test home with a loopback provider. A client drove one session through the REST API of the release:

- It sent 'Remember this greeting.' and 'Take this question back.', and took the second exchange back with `POST /api/v1/sessions/{id}:undo`.
- It sent 'Ask something else instead.' and, while the answer was still coming in, steered 'Make it shorter.' into the turn. The model finished the first answer and then answered the steered message.
- It gave the session a title, and the server shut down normally.

Releases up to 0.42.0 record the undo as a `context.undo` line of its own; 0.43.0 writes `agent.switched` in front of it. 0.43.0 also writes `turn.steer` before the end of the step that the message waited for. `expected/last-sent.json` and `expected/first-sent.json` hold the model context of the last request as @moonshot-ai/kimi-code@0.42.0 sent it: without the exchange that was taken back, and with the first answer in front of the steered message.

The temporary data directory, workspace and HOME paths are replaced with {{DATA_DIR}}, {{WORKSPACE}} and {{HOME}}. Each manifest digest covers the committed template bytes. A released corpus is never rewritten; capture a new writer version into its own directory.
