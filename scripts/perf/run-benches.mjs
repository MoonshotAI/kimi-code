#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { resolve } from "node:path";

import {
  aggregateJsonRuns,
  aggregateTextRuns,
  parseBenchStdout,
  parseJsonLines,
  parseOnly,
} from "./lib/bench-output.mjs";

function readArg(args, name, fallback) {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
}

const args = process.argv.slice(2);
const root = process.cwd();
const manifestPath = resolve(readArg(args, "--manifest", resolve(import.meta.dirname, "bench-manifest.json")));
const outPath = readArg(args, "--out");
const only = parseOnly(readArg(args, "--only"));
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const workloads = manifest.workloads.filter((workload) => only === undefined || only.includes(workload.id));
if (workloads.length === 0) {
  process.stderr.write(`no workload matched --only=${String(readArg(args, "--only"))}\n`);
  process.exit(2);
}

const environment = {
  platform: process.platform,
  bun: Bun.version,
  cpu: cpus()[0]?.model ?? "unknown",
  cpus: cpus().length,
};

const results = [];
for (const workload of workloads) {
  const cwd = resolve(root, workload.cwd ?? ".");
  const repetitions = workload.repetitions ?? 3;
  const runs = [];
  for (let repetition = 1; repetition <= repetitions; repetition += 1) {
    const started = performance.now();
    const result = spawnSync(workload.command, {
      cwd,
      shell: true,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, ...workload.env },
    });
    const wallMs = performance.now() - started;
    if (result.status !== 0) {
      process.stderr.write(
        `[${workload.id}] repetition ${repetition} failed (exit ${String(result.status)}, ${wallMs.toFixed(0)}ms)\n${result.stdout ?? ""}\n${result.stderr ?? ""}\n`,
      );
      process.exit(1);
    }
    if (workload.parser === "json-line") {
      runs.push({ repetition, wallMs, metrics: Object.assign({}, ...parseJsonLines(result.stdout).map((entry) => entry.metrics ?? {})) });
    } else {
      runs.push({ repetition, wallMs, results: parseBenchStdout(result.stdout) });
    }
  }
  const gates =
    workload.parser === "json-line" ? aggregateJsonRuns(runs, workload) : aggregateTextRuns(runs, workload);
  if (Object.keys(gates).length === 0) {
    process.stderr.write(`[${workload.id}] no metrics parsed\n`);
    process.exit(1);
  }
  results.push({ id: workload.id, gate: workload.gate, runs, gates });
  const gateEntry = Object.entries(gates).find(([, value]) => value.gate === true);
  process.stdout.write(
    `[${workload.id}] ${gateEntry?.[0] ?? "no-gate"} median=${String(gateEntry?.[1]?.medianMs)}ms\n`,
  );
}

const payload = { schemaVersion: 1, environment, workloads: results };
const serialized = `${JSON.stringify(payload, null, 2)}\n`;
if (outPath === undefined) {
  process.stdout.write(serialized);
} else {
  writeFileSync(outPath, serialized);
}
