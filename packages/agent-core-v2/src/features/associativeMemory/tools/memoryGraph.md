Record and recall associative memories across sessions.

Surfaces related atoms, concepts, and distilled procedures once per session without flooding context. Separate from the markdown `Memory` store (`Memory({ action: "search" })` searches markdown only; `MemoryGraph` searches this graph only).

## Recall & writing rules

- `recall` matches cue terms (plus paraphrase matches when an embedding provider is configured); reuse note vocabulary in queries for precision. At most 3 distinct notes surface per scope before `limit` applies.
- Writes default to `project` scope (`scope: "global"` for cross-project, `scope: "all"` for reading both). Never write credentials or private keys; the memory code blocks them. Writing a note with the exact same term set refreshes recency without storing a duplicate.

## Actions

- **`write`**: Record a note (`text`, optional `scope`).
  `MemoryGraph({ action: "write", text: "The auth service retries twice before failing." })`
- **`recall`**: Query related atoms and concepts (`query`, optional `limit`, `includeHistory`, `scope`).
  `MemoryGraph({ action: "recall", query: "how does auth retry?" })`
- **`pin` / `forget`**: Keep an atom/concept from decaying (`pin`), or soft-delete it (`forget`, removing active associations while keeping tombstone for `includeHistory`).
  `MemoryGraph({ action: "pin", id: "<atom id>" })`
- **`list`**: List memories by recency (`kind`: atom/concept/procedure, `limit`).
  `MemoryGraph({ action: "list", kind: "concept", limit: 10 })`
- **`export`**: Write graph dump to `memory-export.json` in cwd (`scope`).
- **`replay`**: Re-consolidate contradicted/superseded memories in `project` scope (`limit`).
- **`propose` / `approve`**: Propose a JSON memory-code rule, then approve by `index` after user consent.
  `MemoryGraph({ action: "propose", rule: "{\"id\":\"no-hosts\",\"pattern\":\"internal.example.com\",\"action\":\"block_write\",\"scope\":\"note\",\"reason\":\"internal host\"}" })`
- **`label`**: Rename a concept (`id`, `label`).
- **`reconsolidate`**: Update/supersede recalled memory with new evidence (`id` optional, defaults to last recall, `text`).
- **`audit` / `stats` / `explain` / `rebuild`**: Inspect audit log (`limit`), scope counts (`scope`), recall trace (`query`), or rebuild graph from stored notes (`scope`).

## When to use

- After learning reusable decisions, patterns, or lessons — `write`.
- When a task resembles prior work — `recall`.
- When surfaced memory is wrong — `forget` or `reconsolidate`.
