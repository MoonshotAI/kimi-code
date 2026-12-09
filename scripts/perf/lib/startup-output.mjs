export function percentile(values, p) {
  if (values.length === 0) return;
  const sorted = [...values].toSorted((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

export function median(values) {
  if (values.length === 0) return;
  const sorted = [...values].toSorted((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

export function summarizeSamples(samplesMs, exitCodes) {
  const valid = [];
  for (let index = 0; index < samplesMs.length; index += 1) {
    if (exitCodes[index] === 0) valid.push(samplesMs[index]);
  }
  return {
    validRuns: valid.length,
    medianMs: median(valid),
    p95Ms: percentile(valid, 95),
    minMs: valid.length === 0 ? undefined : Math.min(...valid),
    maxMs: valid.length === 0 ? undefined : Math.max(...valid),
  };
}

export function buildStartupReport(input) {
  const repetitionRuns = input.repetitionRuns.map((run) => {
    const summary = summarizeSamples(run.samplesMs, run.exitCodes);
    return {
      samplesMs: run.samplesMs,
      exitCodes: run.exitCodes,
      stderrSamples: run.stderrSamples ?? [],
      ...summary,
    };
  });
  const allSamples = repetitionRuns.flatMap((run) => run.samplesMs);
  const allExitCodes = repetitionRuns.flatMap((run) => run.exitCodes);
  const overall = summarizeSamples(allSamples, allExitCodes);
  return {
    schemaVersion: 1,
    command: input.command,
    repetitions: input.repetitions,
    runsPerRepetition: input.runsPerRepetition,
    warmup: input.warmup,
    repetitionRuns,
    medianOfMediansMs: median(
      repetitionRuns.map((run) => run.medianMs).filter((value) => typeof value === "number"),
    ),
    p95Ms: overall.p95Ms,
    minMs: overall.minMs,
    maxMs: overall.maxMs,
    validRuns: overall.validRuns,
    expectedRuns: allSamples.length,
    environment: input.environment,
    artifactPath: input.artifactPath ?? null,
    artifactHash: input.artifactHash ?? null,
  };
}
