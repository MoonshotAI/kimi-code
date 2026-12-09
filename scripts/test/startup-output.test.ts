import { describe, expect, it } from "bun:test";

import { buildStartupReport, summarizeSamples } from "../perf/lib/startup-output.mjs";

describe("summarizeSamples", () => {
  it("counts only exit-code-0 samples and computes p95", () => {
    expect(summarizeSamples([10, 20, 30, 40], [0, 0, 0, 1])).toEqual({
      validRuns: 3,
      medianMs: 20,
      p95Ms: 30,
      minMs: 10,
      maxMs: 30,
    });
  });

  it("returns undefined statistics when no sample is valid", () => {
    expect(summarizeSamples([10], [1])).toEqual({
      validRuns: 0,
      medianMs: undefined,
      p95Ms: undefined,
      minMs: undefined,
      maxMs: undefined,
    });
  });
});

describe("buildStartupReport", () => {
  it("computes per-repetition and cross-repetition medians", () => {
    const report = buildStartupReport({
      command: "bun --version",
      repetitions: 2,
      runsPerRepetition: 2,
      warmup: 1,
      repetitionRuns: [
        { samplesMs: [10, 20], exitCodes: [0, 0] },
        { samplesMs: [30, 40], exitCodes: [0, 0] },
      ],
      artifactPath: null,
      artifactHash: null,
      environment: { platform: "win32", bun: "1.4.4", cpu: "test", cpus: 8 },
    });
    expect(report.repetitionRuns.map((run) => run.medianMs)).toEqual([15, 35]);
    expect(report.medianOfMediansMs).toBe(25);
    expect(report.validRuns).toBe(4);
    expect(report.expectedRuns).toBe(4);
    expect(report.artifactPath).toBeNull();
    expect(report.artifactHash).toBeNull();
  });

  it("keeps stderr samples and marks invalid runs", () => {
    const report = buildStartupReport({
      command: "broken",
      repetitions: 1,
      runsPerRepetition: 2,
      warmup: 0,
      repetitionRuns: [{ samplesMs: [5, 6], exitCodes: [0, 1], stderrSamples: ["boom"] }],
      environment: { platform: "win32", bun: "1.4.4", cpu: "test", cpus: 8 },
    });
    expect(report.validRuns).toBe(1);
    expect(report.expectedRuns).toBe(2);
    expect(report.repetitionRuns[0].stderrSamples).toEqual(["boom"]);
  });
});
