# Package graph and coupling (T4.1)

Generated with `scripts/audit/package-graph.mjs` after the nested-workspace fix.

## Totals

- 36 workspaces (including docs, apps/vis, apps/vis/server, apps/vis/web).
- 1,911 edges: 104 package-manifest edges, 1,807 source-import edges; 42 dev edges.
- 0 cycles, 0 dev-only cycles.
- Nested workspaces: `apps/vis` 0 outgoing edges; `apps/vis/server` 4 (3 source + 1 package -> agent-core-v2); `apps/vis/web` 4 (3 source + 1 package -> i18n-shared/node-sdk). Before the fix every one of those 6 source edges was reported from `apps/vis`; the fixture in `scripts/test/package-graph.test.ts` pins the longest-prefix attribution.

## Direction review

- package -> app edges: 0. Packages never depend on an application.
- app -> app edges: 3, all `apps/kimi-code` -> `apps/vis/{server,web}` (`src/cli/sub/vis.ts` and the manifest), which is the CLI launching the visualizer on demand.
- The only app -> package source edges are the expected consumers (kimi-code, desktop, vscode -> packages). No cross-layer back edge was found.
- dev edges (42) are test/build-only and are excluded from the cycle check when they are package-manifest dev dependencies.

## Existing checks

| check | result | log |
|---|---|---|
| `bun run check:deep-imports` | OK | `check-deep-imports.log` |
| `cd packages/agent-core-v2 && bun run lint:imports` | OK (2,319 files) | `check-import-boundaries.log` |
| `bun run sherif` | no issues | `check-sherif.log` |

The engine's remote-executor boundary rules (server imports limited to node builtins, protocol and the host services) are enforced by `lint:imports`; the graph adds a coarse workspace-level view and confirms there is no package -> app edge or cycle for those checks to miss.

## Residual

- The graph only sees declared package dependencies and static `src/**` imports; dynamic `import()` strings are included when collected by `collectModuleSpecifiers`, but runtime-only edges (spawned binaries, plugin loading) are out of scope.
- `docs` is a workspace without `src/`, so it contributes no source edges.
