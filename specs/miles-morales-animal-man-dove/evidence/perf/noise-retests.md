# Noise retests (T1.3/T1.4/T1.6, revised R1.3)

Command for every run: `bun scripts/perf/run-benches.mjs --manifest scripts/perf/bench-manifest.json --only W2,W3` (six invocations, each 3 repetitions = 18 samples), plus three `--only W6` invocations and three 50k-record controls.

## W2 vs immediate before (before-T1.3.json, n=3)

| label | before median | after median (n=18) | delta | verdict |
|---|---|---|---|---|
| tool-exchange heavy > current (gate) | 0.8050 | 0.7735 | -3.91% | no regression |
| typical mid-session > current | 0.0270 | 0.0250 | -7.41% | faster |
| adjacent merge > current | 0.2210 | 0.2180 | -1.36% | no regression |
| tool-exchange heavy > legacy (comparator) | 0.7690 | 0.7305 | -5.01% | faster |

All W2 production labels are within 5% or faster; the gate is a ceiling, not a 1.5x improvement.

## W3 vs immediate before (before-T1.4.json, n=3)

| metric | before median | after median (n=18) | delta | after range |
|---|---|---|---|---|
| search.terms.400 (gate) | 0.1000 | 0.1018 | +1.80% | 0.0548 - 0.1347 |
| search.literal.400 | 0.1285 | 0.1372 | +6.77% | 0.1028 - 0.1668 |
| search.page1.400 | 0.1080 | 0.1029 | -4.72% | 0.0797 - 0.1453 |
| search.page10.400 | 0.0782 | 0.0830 | +6.20% | 0.0687 - 0.1116 |

The search production code is unchanged in this worktree (`git diff` touches no `packages/kap-server/src/search/**` path). The after distributions overlap the 3-sample before values, and the per-run spread is 2x on the gate metric (CV 13-22%). The two labels above 5% are recorded as measurement noise under the revised R1.3 clause, not as code regressions.

## W6 workload size and control

The official bench was enlarged to 80,001 records / 13.8 MB to satisfy R1.1 (50,001 records serialize to 8.6 MB, below the 10 MB floor). The T0.5 baseline was measured on the 50,001-record bench, so the 80k final (11.0 ms) is not directly comparable.

Like-for-like control: `KIMI_BENCH_W6_ITERATIONS=12500` (50,001 records, 8,608,401 bytes) on the final tree:

| control run | session.replay.p50 |
|---|---|
| 1 | 6.2410 |
| 2 | 6.2616 |
| 3 | 6.4966 |
| median | 6.2616 |

Baseline 6.8139 -> control 6.2616 = **1.088x** (no regression). The 80k final is a larger-workload measurement, not a regression.

## W5 vs T0.5 baseline (3 retest invocations, 9 samples)

| production label | T0.5 baseline | retest median | delta |
|---|---|---|---|
| TUI steady-state frame (gate) | 0.9920 | 0.9660 | -2.62% |
| render memo — flat child > cached (warm) | 0.0160 | 0.0160 | 0.00% |
| render memo — via GutterContainer > cached (warm) | 0.0300 | 0.0300 | 0.00% |

The one-shot final values (0.908 frame, 0.017 flat cached) are within the retest spread; all production labels are within 5% of the baseline.
