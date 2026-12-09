# Scoreboard (revised R1.3, final after Batch C)

Environment: Windows, Bun 1.4.4, same machine. Baseline: `evidence/baseline/bench-before.json` / `startup-before-w1a,w1b.json` (T0.5). Final: `evidence/final/bench-final.json` / `startup-final-w1a,w1b.json`, measured after the final `apps/kimi-code` build (`dist/main.mjs` sha256 `2b66825c35999fd6f9d7613d3fe809d9c6af2cf402c4acfa47429f4d6f073cf2`). Noise retests: `evidence/perf/noise-retests.md`.

## Startups (W1)

| workload | command | baseline | final | ratio | verdict |
|---|---|---|---|---|---|
| W1a | `bun dist/main.mjs --version` | 45.949 | 46.878 | 0.980x | within 5% |
| W1b | `bun dist/main.mjs doctor config` | 428.373 | 398.896 | 1.074x | below 15% -> approved profile-backed ceiling |

W1b immediate before T1.2: 409.626 -> 398.896 = 1.027x. Ceiling evidence: `hotspots.md`, `why-not-100x.md`, architecture report finding 1 (`validate-config.ts` imports the engine root; `src-BgI` 11.1 MB + `entry-shared` 1.7 MB). Both runs: 60/60 valid, all samples exit 0.

## Main gates

| gate | baseline | final | ratio | verdict |
|---|---|---|---|---|
| W2 `tool-exchange heavy (6000) > current` | 0.8560 | 0.8040 | 1.065x | no regression; ceiling |
| W3 `search.terms.400` | 0.1160 | 0.0957 | 1.212x | no regression; ceiling |
| W4 `session.list.p50` | 376.534 | 35.826 | 10.510x | >=1.5x |

One non-ceiling gate (W4) reaches 1.5x; W1b and W2/W3 are approved ceilings. Revised R1.3 accepts W4 + the approved W4-only deviation (`decisions.md`, 2026-12-09).

## Production labels and comparators

| workload | label | kind | baseline | final | delta | verdict |
|---|---|---|---|---|---|---|
| W2 | typical mid-session > current | production | 0.0260 | 0.0260 | 0.00% | within 5% |
| W2 | adjacent merge > current | production | 0.2240 | 0.2190 | -2.23% | faster |
| W2 | tool-exchange heavy > legacy | comparator | 0.7410 | 0.7130 | -3.78% | recorded |
| W2 | adjacent merge > legacy | comparator | 82.4150 | 76.2520 | -7.48% | recorded |
| W3 | search.literal.400 | production | 0.1423 | 0.1355 | -4.78% | within 5% |
| W3 | search.page1.400 | production | 0.1036 | 0.1285 | +24.03% | one-shot outlier; retest median 0.1029 (1.007x, noise) |
| W3 | search.page10.400 | production | 0.1061 | 0.0768 | -27.62% | faster |
| W4 | session.list.p95 | production | 418.904 | 39.226 | -90.64% | faster |
| W5 | TUI steady-state frame | production (gate) | 0.9920 | 0.9640 | -2.82% | within 5% |
| W5 | flat child cached (warm) | production | 0.0160 | 0.0160 | 0.00% | within 5% |
| W5 | GutterContainer cached (warm) | production | 0.0300 | 0.0250 | -16.67% | faster |
| W5 | uncached labels | comparator | 4.166/4.578 | 3.804/4.121 | -8.7%/-10.0% | recorded |
| W6 | session.replay.p50 | production | 6.8139 | 10.2184 (80k records) | workload enlarged | control below |
| W6 | session.replay.p95 | production | 16.7767 | 21.7223 (80k records) | workload enlarged | control below |

W3 noise: six invocations, 18 samples against the immediate before: terms +1.80%, literal +6.77%, page1 -4.72%, page10 +6.20%, with the search production code unchanged (`evidence/perf/noise-retests.md`). The one-shot final page1 (0.1285) is an outlier; the 18-sample median against T0.5 is 0.1029 (1.007x).

W6 control: the official bench was enlarged to 80,001 records / 13.8 MB to meet R1.1 (50,001 records serialize to 8.6 MB). On the baseline-comparable 50,001-record workload the final tree measures 6.2616 ms vs baseline 6.8139 ms = 1.088x; the 80k final is a larger workload, not a regression.

## R1.3 verdict

- W1b: 1.074x with the approved profile-backed ceiling.
- Main gates: W4 10.510x; W2/W3 ceilings, W4-only deviation approved.
- Production labels: W2/W5 within 5%; W3 within 5% under the 6-run noise retest; W6 1.088x on the comparable workload; W1a 0.980x.
- Revised R1.3 is satisfied. The literal 100x is not achieved; the best measured result is W4 10.510x.
