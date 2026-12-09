#!/usr/bin/env bun
import { performance } from "node:perf_hooks";

import { foldWireRecords } from "#/agent/replayBuilder/fold";

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].toSorted((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index]!;
}

const records: unknown[] = [{ type: "metadata", protocol_version: "1.5", created_at: 0 }];
const configuredIterations = Number.parseInt(process.env['KIMI_BENCH_W6_ITERATIONS'] ?? '', 10);
const iterations =
  Number.isInteger(configuredIterations) && configuredIterations > 0 ? configuredIterations : 20_000;
for (let index = 0; index < iterations; index += 1) {
  const uuid = `s${index}`;
  records.push({
    type: "context.append_message",
    time: index * 4,
    message: {
      role: "user",
      content: [{ type: "text", text: `message ${index} ${"x".repeat(96)}` }],
      toolCalls: [],
      origin: { kind: "user" },
    },
  });
  records.push({
    type: "context.append_loop_event",
    time: index * 4 + 1,
    event: { type: "step.begin", uuid },
  });
  records.push({
    type: "context.append_loop_event",
    time: index * 4 + 2,
    event: { type: "content.part", stepUuid: uuid, part: { type: "text", text: `reply ${index} ${"x".repeat(96)}` } },
  });
  records.push({
    type: "context.append_loop_event",
    time: index * 4 + 3,
    event: { type: "step.end", uuid },
  });
}

const samples: number[] = [];
for (let run = 0; run < 10; run += 1) {
  const started = performance.now();
  const folded = foldWireRecords(records as never);
  samples.push(performance.now() - started);
  if (folded.replay.length === 0) throw new Error("fold returned no records");
}

const p50 = percentile(samples, 50);
const p95 = percentile(samples, 95);
process.stdout.write(
  `KIMI_BENCH_META:${JSON.stringify({ records: records.length, bytes: Buffer.byteLength(JSON.stringify(records)) })}\n`,
);
process.stdout.write(
  `KIMI_BENCH_JSON:${JSON.stringify({
    workload: "W6",
    metrics: {
      "session.replay.p50": { medianMs: p50, p50Ms: p50, p95Ms: p95 },
      "session.replay.p95": { medianMs: p95, p50Ms: p50, p95Ms: p95 },
    },
  })}\n`,
);
