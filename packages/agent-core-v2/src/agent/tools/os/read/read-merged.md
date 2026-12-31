Read a UTF-8 or UTF-16 text file, an image, or a video file from the active environment's filesystem, or a `kimi-file://` attachment of this session.

The path may be a `kimi-file://` attachment reference. Its bytes come from the current session's storage, independently of the workspace environment. Next Read keeps the reference so pagination also works after a fork. For an unsupported binary attachment, the error includes a server-local path when available; a converter must be able to access that filesystem.

If the user provides a concrete file path, call Read directly. Do not `Glob`, `ls`, or otherwise pre-check known file paths; missing or invalid file paths return errors you can handle.

- Images and videos up to ${MAX_MEDIA_MEGABYTES}MB are returned directly when the current model supports that input type. After generating or editing media via commands or scripts, read the result back before continuing.
- Large images are downsampled or re-encoded to fit model limits; to inspect fine detail, use Bash or an image-processing tool to crop the region into a separate file and Read it.
- For text files, reads up to ${DEFAULT_N_LINES} lines by default, bounded by `max_chars`: ${DEFAULT_MAX_CHARS} by default, up to ${MAX_CHARS}. `line_offset`, `column_offset`, `n_lines` and `max_chars` apply only to text files.
- When you already know which part of a text file you need, pass `line_offset` and `n_lines` to read only that section instead of reading the whole file. For larger files where the target line numbers are unknown, use `Grep` on the file first to locate the relevant lines.
- Text output is `<line-number>\t<content>` per line. A `<system>` status block may follow; it is not part of the file.
- If the status block reports an incomplete range, use `Grep` to jump to the specific section you need, or pass its `Next Read` arguments only when sequential reading is required.
- After a successful `Edit`/`Write`, do not re-read solely to prove the write landed.
