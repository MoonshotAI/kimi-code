# Why not 100x (T1.7)

## Measured fixed costs

- Process start floor: W1a `--version` is 44.910 ms for the final build. This is Bun process startup plus the launcher's light imports and cannot be removed by application code.
- CLI/engine load for a real command: W1b `doctor config` is 420.763 ms. The built profile attributes 29.5% to `entry-shared` (1.7 MB) and 28.7% to `src-BgI` (11.1 MB); the latter is the `@moonshot-ai/agent-core-v2` root, imported by `apps/kimi-code/src/cli/v2/validate-config.ts:22` so every config section's side-effect registration runs before `ConfigRegistry` is constructed. The doctor chunk itself is 0.8% of the profile.
- W4 `session.list.p50` after the fix is 38.613 ms for 2,000 session files at 16-way bounded concurrency; the remaining time is the real per-file metadata read plus summary construction and sort, not removable by more concurrency.
- W3 `search.terms.400` is ~0.1 ms; the warm-query worker round trip and host normalization dominate. The worker hop is structural.
- W2 `tool-exchange heavy history` is ~0.8 ms; the projection's text scans and array construction dominate.
- W6 `session.replay.p50` is ~6.2 ms; the fold's turns/records matching and append path dominate.

## Amdahl calculation

- With W1b at 420.763 ms and the process floor at 44.910 ms, at most 89% of the measured doctor command can be optimized by application changes. A 10x speedup of the command would require eliminating nearly all of the engine/config load, which means a different validation architecture.
- For W4, the fixed per-file I/O plus the measured 38.613 ms after 16-way concurrency leaves little room for 100x; the original 313.662 ms serial path already achieved 7.89x by overlapping I/O, and 9.75x through the runner.
- 100x on every measured workload would require removing process startup, module evaluation, real file I/O and protocol/worker waits. Those are fixed costs of the current architecture.

## What a 10x/100x would require (not done)

- A precompiled config schema / config-only registration entry that avoids the 11.1 MB engine root for `doctor`.
- A persistent process or daemon that amortizes startup across commands.
- A different search backend that serves small indexes without the worker hop.
- An index/cache for session metadata that removes the 2,000-file scan.
- None of these is a startup loading change; they are product-level architecture changes.

## Conclusion

100x is not achieved. The measured best is W4 at 9.75x (runner) / 7.89x (direct), and the remaining workloads are at or near their fixed-cost floors. The 100x literal target is not reachable by the bounded changes in this spec.
