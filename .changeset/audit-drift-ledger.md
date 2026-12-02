---
---

Developer tooling only, no user-visible change. `tools/review`'s upstream-drift check now also reports files upstream added after the fork point that this branch never carried, instead of only files this branch deleted. `scripts/upstream-ledger.mjs` now holds every `ported`/`equivalent` row to a per-PR file-completeness check, refuses to promote a closed row from a passing probe, and its probe runner matches Bun's leaf test names, matches grep patterns literally, rejects joined or path-only probes at write time, and records only foreign-runner suites and bunfig-excluded targets that never ran as skipped — a test that runs and fails still fails.
