Read a UTF-8 or UTF-16 text file from the active environment's filesystem, or a `kimi-file://` attachment of this session.

The path may be a `kimi-file://` attachment reference. Its bytes come from the current session's storage, independently of the workspace environment. Next Read keeps the reference so pagination also works after a fork. For a binary attachment, the error includes a server-local path when available; a converter must be able to access that filesystem.

If the user provides a concrete file path to a text file, call Read directly. Do not `Glob`, `ls`, or otherwise pre-check known text file paths; missing or invalid file paths return errors you can handle.

- Reads up to ${DEFAULT_N_LINES} lines by default, bounded by `max_chars`: ${DEFAULT_MAX_CHARS} by default, up to ${MAX_CHARS}.
- When you already know which part of a file you need, pass `line_offset` and `n_lines` to read only that section instead of reading the whole file. For larger files where the target line numbers are unknown, use `Grep` on the file first to locate the relevant lines.
- Output is `<line-number>\t<content>` per line. A `<system>` status block may follow; it is not part of the file.
- If the status block reports an incomplete range, use `Grep` to jump to the specific section you need, or pass its `Next Read` arguments only when sequential reading is required.
- After a successful `Edit`/`Write`, do not re-read solely to prove the write landed.
