# CPU hotspots (T1.1)

Method: Bun 1.4.4 `--cpu-prof --cpu-prof-md`; profiles in `specs/miles-morales-animal-man-dove/evidence/perf/profiles/`. Each workload produced a `.cpuprofile` and `.md`.

Caveats:

- The full test baseline was still running during capture (2026-12-08 ~10:40), so these percentages are for hotspot ranking, not final timing.
- W2 was profiled with `KIMI_BENCH_ONLY=current`, so the legacy comparator is absent.
- W3 and W4 were re-profiled with `KIMI_BENCH_QUERY_ITERATIONS=5000` / `KIMI_BENCH_W4_SESSIONS=200 KIMI_BENCH_W4_ITERATIONS=200` so the measured path dominates setup; default bench behavior is unchanged.
- W1b profiles the source entry (`apps/kimi-code/src/main.ts`) with the raw-text loader; timing uses the built `dist/main.mjs`.

## W1b — `doctor config` (749.5 ms, 271 samples)

Module evaluation dominates. `require` total 97.2%; zod `init` total 18.6%; semver `makeSafeRegex` and gaxios appear in the top 10. The top self entries are native module-evaluation frames, so the actionable conclusion is dependency/module loading, not a hot source function.

| Self% | Function | Location |
|---:|---|---|
| 50.1% | `anonymous` (module evaluation) | `[native code]` |
| 13.8% | `for` (module evaluation) | `[native code]` |
| 3.3% | `set` | `[native code]` |
| 1.7% | `(anonymous)` | `node_modules/gaxios/build/cjs/src/gaxios.js` |
| 1.4% | `Date` | `[native code]` |
| 1.2% | `makeSafeRegex` | `node_modules/semver/internal/re.js` |

Candidate: defer command-module and heavy dependency evaluation for non-interactive commands (e.g. only register the argv-selected command before parsing), then re-measure W1b.

## W2 — current projection (173.4 ms, 112 samples)

| Self% | Function | Location |
|---:|---|---|
| 14.0% | `isEmptyOutputText` | `packages/agent-core-v2/src/agent/contextMemory/toolResultRender.ts:81` |
| 9.6% | `flushMerge` | `packages/agent-core-v2/src/agent/contextProjector/projection.ts:221` |
| 4.5% | `isBlankText` | `packages/agent-core-v2/src/agent/contextProjector/projection.ts:443` |
| 4.1% | `flattenBlocks` | `packages/agent-core-v2/src/agent/contextProjector/projection.ts:255` |
| 4.1% | `markForeignBetween` | projection/fold path |
| 4.0% | `toWireMessage` | wire conversion |
| 2.9% | `cleanContent` | projection path |
| 2.4% | `pairBlocks` | projection path |

Candidate: reduce repeated text scans and intermediate arrays in the tool-result/empty-text path; cache or fuse the blank-text checks; re-measure the gate label only.

## W3 — global search (production-path re-profile)

| Self% | Function | Location |
|---:|---|---|
| 26.6% | `postMessage` | `[native code]` (search worker host) |
| 14.5% | `anonymous` | `[native code]` |
| 5.5% | `stat` | `[native code]` |
| 5.5% | `(anonymous)` | `node_modules/zod/v4/core/checks.js` |
| 4.1% | `stringify` | `[native code]` |
| 3.7% | `join` | `[native code]` |
| 3.6% | `async searchIndex` | `packages/kap-server/src/search/searchService.ts:450` |

Candidate: the worker round trip dominates the warm query; investigate whether the backend can serve small indexes without a per-query worker hop, or batch/normalize less per query. If the worker hop is irreducible, record the ceiling in `why-not-100x.md` and do not claim a 1.5× gate.

## W4 — session list, 200 sessions / 200 listRecent calls

| Self% | Function | Location |
|---:|---|---|
| 28.3% | `bytes` | `[native code]` (file reads) |
| 11.6% | `file` | `[native code]` |
| 10.8% | `normalizeWindowsPath` | `node_modules/pathe/dist/shared/pathe...mjs:17` |
| 6.7% | `stat` | `[native code]` |
| 5.6% | `parse` | `[native code]` |
| 3.7% | `normalizeString` | `node_modules/pathe/dist/shared/pathe...mjs:146` |
| 3.7% | `normalize` | pathe |

Candidate: the legacy `collectAuthoritative` path reads every session state file sequentially and normalizes paths repeatedly. Parallelize bounded reads and normalize once per summary; re-measure `session.list.p50` (baseline 376.5 ms at 2,000 sessions).

## W6 — replay fold (112.9 ms, 91 samples)

| Self% | Function | Location |
|---:|---|---|
| 9.9% | `map` | `[native code]` |
| 7.5% | `matchWireTurnInputRecords` | `packages/agent-core-v2/src/wire/turnInput.ts:75` |
| 7.2% | `stringify` | `[native code]` |
| 7.0% | `(module)` | `packages/agent-core-v2/test/agent/replayBuilder/replay.bench.ts:20` (test data construction; not production) |
| 5.8% | `push` | `packages/agent-core-v2/src/agent/replayBuilder/fold.ts:322` |
| 5.3% | `appendLoopEvent` | `packages/agent-core-v2/src/agent/replayBuilder/fold.ts:400` |
| 3.1%+2.8% | `buildAppendTarget` | fold path |

Candidate: reduce map/array churn in `appendLoopEvent`/`matchWireTurnInputRecords`; exclude the bench-data `(module)` frame from conclusions.

## Next

Measure each candidate with the same runner before/after, keep only changes that clear the noise threshold, and record the ratios in `scoreboard.md`.
