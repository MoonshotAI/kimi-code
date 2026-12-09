#!/usr/bin/env bun
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";

import type { SessionSummary } from "@moonshot-ai/agent-core-v2";

import { drainGlobalSearchDisposals } from "../../src/search/searchService";
import { makeService, medianMs, staticIndex, writeCorpus } from "./benchSupport";

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].toSorted((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index]!;
}

const sessions = 400;
const queryIterations = Number(process.env['KIMI_BENCH_QUERY_ITERATIONS'] ?? "14");
const home = await mkdtemp(join(tmpdir(), "kimi-kap-search-bench-"));
const all: SessionSummary[] = [];
const service = makeService(home, staticIndex(all));
await writeCorpus(home, 0, sessions);
await service.reindex();
await service.search({ query: "compaction" });

const terms: number[] = [];
const literal: number[] = [];
const page1: number[] = [];
const page10: number[] = [];
const eld = monitorEventLoopDelay();
eld.enable();
try {
  let page = await service.search({ query: "message", sort: "time_desc", pageSize: 20 });
  const tokens: (string | undefined)[] = [undefined];
  for (let index = 1; index < 10; index += 1) {
    tokens.push(page.pageToken);
    page = await service.search({
      query: "message",
      sort: "time_desc",
      pageSize: 20,
      pageToken: page.pageToken,
    });
  }
  for (let run = 0; run < queryIterations; run += 1) {
    terms.push(await medianMs(() => service.search({ query: "compaction" }), 1));
    literal.push(await medianMs(() => service.search({ query: "message 3 about", mode: "literal" }), 1));
    page1.push(
      await medianMs(() => service.search({ query: "message", sort: "time_desc", pageSize: 20 }), 1),
    );
    page10.push(
      await medianMs(
        () =>
          service.search({
            query: "message",
            sort: "time_desc",
            pageSize: 20,
            pageToken: tokens[9],
          }),
        1,
      ),
    );
  }
} finally {
  eld.disable();
}

const metrics = {
  "search.terms.400": {
    medianMs: percentile(terms, 50),
    p50Ms: percentile(terms, 50),
    p95Ms: percentile(terms, 95),
  },
  "search.literal.400": {
    medianMs: percentile(literal, 50),
    p50Ms: percentile(literal, 50),
    p95Ms: percentile(literal, 95),
  },
  "search.page1.400": {
    medianMs: percentile(page1, 50),
    p50Ms: percentile(page1, 50),
    p95Ms: percentile(page1, 95),
  },
  "search.page10.400": {
    medianMs: percentile(page10, 50),
    p50Ms: percentile(page10, 50),
    p95Ms: percentile(page10, 95),
  },
  "search.eventLoop.p99": {
    medianMs: eld.percentile(99) / 1e6,
    p50Ms: eld.percentile(99) / 1e6,
    p95Ms: eld.max / 1e6,
  },
};

service.dispose();
await drainGlobalSearchDisposals();
await rm(home, { recursive: true, force: true });
process.stdout.write(`KIMI_BENCH_JSON:${JSON.stringify({ workload: "W3", metrics })}\n`);
