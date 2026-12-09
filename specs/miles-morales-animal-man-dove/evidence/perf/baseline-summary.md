# Benchmark baseline (Phase 0)

Environment: Windows 11, Bun 1.4.4, Intel(R) Core(TM) Ultra 9 285K, 24 CPUs.

Artifact: `apps/kimi-code/dist/main.mjs` sha256 `3f8e893d5ee8f8d36f39d21ef39055d39479197802257fa66d00b47db12a4f43`.

## CLI cold start (startup.mjs, 3 repetitions x 20 runs)

| workload | command | medianOfMedians | p95 | valid |
|---|---|---:|---:|---:|
| W1a | `bun apps/kimi-code/dist/main.mjs --version` | 45.949 ms | 48.137 ms | 60/60 |
| W1b | `bun apps/kimi-code/dist/main.mjs doctor config` | 428.373 ms | 465.705 ms | 60/60 |

## W2-W6 gate metrics (run-benches, 3 repetitions)

| workload | gate metric | median | class |
|---|---|---:|---|
| W2 | `tool-exchange heavy history (6000 messages) > current (single-pass)` | 0.856 ms | production |
| W3 | `search.terms.400` | 0.116 ms | production |
| W4 | `session.list.p50` | 376.534 ms | production |
| W5 | `TUI steady-state frame > 30000-line transcript, one spinner line change per frame` | 0.992 ms | production |
| W6 | `session.replay.p50` | 6.814 ms | production |

Comparator labels recorded but not gated: W2 `legacy *`, W5 `uncached`.

## Notes

- W2's current tool-exchange label (0.856 ms) is slower than its legacy comparator (0.741 ms) in this baseline; the gate is the production `current` path.
- W3's `search.eventLoop.p99` recorded 0 ms in this run; it is not a gate.
- W4's p95 is 418.904 ms; W6's p95 is 16.777 ms.
- The full test baseline is still running; this file covers only the benchmark portion of T0.5.
