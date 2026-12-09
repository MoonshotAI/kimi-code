#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";

import { buildStartupReport } from "./lib/startup-output.mjs";

function readArg(args, name, fallback) {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
}

const args = process.argv.slice(2);
const command = readArg(args, "--command");
if (command === undefined) {
  process.stderr.write("usage: bun scripts/perf/startup.mjs --command <command> [--repetitions 3] [--runs 20] [--warmup 1] [--artifact <path>] [--json <path>]\n");
  process.exit(2);
}
const repetitions = Number(readArg(args, "--repetitions", "3"));
const runsPerRepetition = Number(readArg(args, "--runs", "20"));
const warmup = Number(readArg(args, "--warmup", "1"));
const artifactPath = readArg(args, "--artifact");
const jsonPath = readArg(args, "--json");

let artifactHash = null;
if (artifactPath !== undefined) {
  try {
    artifactHash = createHash("sha256").update(readFileSync(artifactPath)).digest("hex");
  } catch (error) {
    process.stderr.write(`cannot read artifact ${artifactPath}: ${String(error)}\n`);
    process.exit(2);
  }
}

const repetitionRuns = [];
for (let repetition = 1; repetition <= repetitions; repetition += 1) {
  for (let index = 0; index < warmup; index += 1) {
    spawnSync(command, { shell: true, encoding: "utf8" });
  }
  const samplesMs = [];
  const exitCodes = [];
  const stderrSamples = [];
  for (let index = 0; index < runsPerRepetition; index += 1) {
    const started = performance.now();
    const result = spawnSync(command, { shell: true, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    samplesMs.push(performance.now() - started);
    exitCodes.push(result.status ?? 1);
    if ((result.stderr ?? "").length > 0) stderrSamples.push(result.stderr.trim());
  }
  repetitionRuns.push({ samplesMs, exitCodes, stderrSamples });
}

const report = buildStartupReport({
  command,
  repetitions,
  runsPerRepetition,
  warmup,
  repetitionRuns,
  artifactPath,
  artifactHash,
  environment: {
    platform: process.platform,
    bun: Bun.version,
    cpu: cpus()[0]?.model ?? "unknown",
    cpus: cpus().length,
  },
});

const serialized = `${JSON.stringify(report, null, 2)}\n`;
if (jsonPath === undefined) {
  process.stdout.write(serialized);
} else {
  writeFileSync(jsonPath, serialized);
}
if (report.validRuns !== report.expectedRuns) {
  process.stderr.write(
    `invalid runs: ${String(report.validRuns)}/${String(report.expectedRuns)} exited 0\n`,
  );
  process.exit(1);
}
