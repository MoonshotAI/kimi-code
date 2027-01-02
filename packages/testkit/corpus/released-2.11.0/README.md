# Released conversation fixture

The npm distribution of @moonshot-ai/kimi-code@2.11.0 wrote this session. The package integrity in manifest.json comes from its registry entry and matched the downloaded package.

`pnpm qa:capture-released 2.11.0 --everyday` installed the release without install scripts and started its KAP server in an `old-workspace` workspace of an isolated test home, with a loopback provider and the permission mode `yolo`. A client drove one session the way people use it on an ordinary day:

- 'Remember this greeting.', answered without tools.
- 'Write a note and check the workspace.', answered with Write and Bash in one step, Edit in the next, and a last message.
- 'Take this question back.', taken back with `:undo` after its answer.
- The skill `tidy-up` with the arguments 'the whole note'.
- 'Ask something else instead.', with 'Make it shorter.' steered in while the answer was still coming in.
- 'Tell me a long story.', stopped after the first words of the answer.
- 'Say goodbye.', answered. The session then got a title and the server shut down normally.

`expected/last-sent.json` and `expected/first-sent.json` hold the model context of the last request as @moonshot-ai/kimi-code@2.11.0 sent it; the messages in front of a prompt are what the release sent before that prompt. `expected/turns.json` holds the turns @moonshot-ai/kimi-code@2.11.0 itself returned from its KAP server.

The temporary data directory, workspace and HOME paths are replaced with {{DATA_DIR}}, {{WORKSPACE}} and {{HOME}}. Each manifest digest covers the committed template bytes. A released corpus is never rewritten; capture a new writer version into its own directory.
