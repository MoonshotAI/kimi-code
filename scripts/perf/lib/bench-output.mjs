const BENCH_LINE = /^(?<label>.+?)\s+(?<value>[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+ms\/op$/;

export function parseBenchStdout(stdout) {
  const results = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = BENCH_LINE.exec(line.trim());
    if (match?.groups === undefined) continue;
    results.push({ label: match.groups.label.trim(), msPerOp: Number(match.groups.value) });
  }
  return results;
}

export function parseJsonLines(stdout) {
  const results = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("KIMI_BENCH_JSON:")) continue;
    results.push(JSON.parse(trimmed.slice("KIMI_BENCH_JSON:".length)));
  }
  return results;
}

export function parseOnly(value) {
  if (value === undefined) return;
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

export function median(values) {
  if (values.length === 0) return;
  const sorted = [...values].toSorted((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

export function classFor(name, workload) {
  const comparator = workload.comparator ?? [];
  if (comparator.some((pattern) => new RegExp(pattern).test(name))) return "comparator";
  const production = workload.production ?? [];
  if (production.length === 0 || production.some((pattern) => new RegExp(pattern).test(name))) {
    return "production";
  }
  return "other";
}

function isGate(name, workload) {
  return workload.gate === undefined ? false : new RegExp(workload.gate).test(name);
}

export function aggregateTextRuns(runs, workload) {
  const samples = new Map();
  for (const run of runs) {
    for (const result of run.results) {
      if (!samples.has(result.label)) samples.set(result.label, []);
      samples.get(result.label).push(result.msPerOp);
    }
  }
  const gates = {};
  for (const label of [...samples.keys()].toSorted((left, right) => left.localeCompare(right))) {
    const values = samples.get(label);
    gates[label] = {
      medianMs: median(values),
      samplesMs: values,
      class: classFor(label, workload),
      gate: isGate(label, workload),
    };
  }
  return gates;
}

export function aggregateJsonRuns(runs, workload) {
  const samples = new Map();
  for (const run of runs) {
    for (const [name, metric] of Object.entries(run.metrics ?? {})) {
      if (!samples.has(name)) samples.set(name, { medianMs: [], p50Ms: [], p95Ms: [] });
      const bucket = samples.get(name);
      if (typeof metric.medianMs === "number") bucket.medianMs.push(metric.medianMs);
      if (typeof metric.p50Ms === "number") bucket.p50Ms.push(metric.p50Ms);
      if (typeof metric.p95Ms === "number") bucket.p95Ms.push(metric.p95Ms);
    }
  }
  const gates = {};
  for (const name of [...samples.keys()].toSorted((left, right) => left.localeCompare(right))) {
    const bucket = samples.get(name);
    gates[name] = {
      medianMs: median(bucket.medianMs),
      p50Ms: median(bucket.p50Ms),
      p95Ms: median(bucket.p95Ms),
      class: classFor(name, workload),
      gate: isGate(name, workload),
    };
  }
  return gates;
}
