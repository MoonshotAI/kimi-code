import { describe, expect, it } from "bun:test";

import {
  aggregateJsonRuns,
  aggregateTextRuns,
  classFor,
  median,
  parseBenchStdout,
  parseJsonLines,
  parseOnly,
} from "../perf/lib/bench-output.mjs";

describe("parseBenchStdout", () => {
  it("parses a normal label", () => {
    expect(parseBenchStdout("alpha 1.25 ms/op\n")).toEqual([{ label: "alpha", msPerOp: 1.25 }]);
  });

  it("parses labels with spaces", () => {
    expect(parseBenchStdout("group > current (single-pass) 0.031 ms/op\n")).toEqual([
      { label: "group > current (single-pass)", msPerOp: 0.031 },
    ]);
  });

  it("parses scientific notation", () => {
    expect(parseBenchStdout("tiny 1.23e-4 ms/op\nbig 1E-3 ms/op\n")).toEqual([
      { label: "tiny", msPerOp: 0.000123 },
      { label: "big", msPerOp: 0.001 },
    ]);
  });

  it("ignores unrelated lines", () => {
    expect(parseBenchStdout("noise\n")).toEqual([]);
  });
});

describe("parseJsonLines", () => {
  it("parses KIMI_BENCH_JSON payloads", () => {
    const payload = { workload: "W3", metrics: { "search.terms.400": { medianMs: 1.2 } } };
    expect(parseJsonLines(`KIMI_BENCH_JSON:${JSON.stringify(payload)}\n`)).toEqual([payload]);
  });
});

describe("parseOnly", () => {
  it("splits comma-separated ids", () => {
    expect(parseOnly("W4, W6")).toEqual(["W4", "W6"]);
    expect(parseOnly(undefined)).toBeUndefined();
  });
});

describe("median", () => {
  it("computes odd and even medians", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeUndefined();
  });
});

describe("classFor and gate selectors", () => {
  it("classifies production and comparator labels", () => {
    const workload = { production: ["current"], comparator: ["legacy"] };
    expect(classFor("group > current", workload)).toBe("production");
    expect(classFor("group > legacy", workload)).toBe("comparator");
    expect(classFor("other", workload)).toBe("other");
  });
});

describe("aggregateTextRuns", () => {
  it("aggregates duplicate labels and marks the gate", () => {
    const workload = { gate: "current", production: ["current"], comparator: ["legacy"] };
    const gates = aggregateTextRuns(
      [
        { results: [{ label: "current", msPerOp: 2 }] },
        { results: [{ label: "current", msPerOp: 4 }, { label: "legacy", msPerOp: 9 }] },
      ],
      workload,
    );
    expect(gates.current).toEqual({
      medianMs: 3,
      samplesMs: [2, 4],
      class: "production",
      gate: true,
    });
    expect(gates.legacy.class).toBe("comparator");
    expect(gates.legacy.gate).toBe(false);
  });
});

describe("aggregateJsonRuns", () => {
  it("aggregates metrics and keeps p50/p95", () => {
    const workload = { gate: "session.list.p50", production: [".*"], comparator: [] };
    const gates = aggregateJsonRuns(
      [
        { metrics: { "session.list.p50": { medianMs: 10, p50Ms: 10, p95Ms: 20 } } },
        { metrics: { "session.list.p50": { medianMs: 20, p50Ms: 20, p95Ms: 30 } } },
      ],
      workload,
    );
    expect(gates["session.list.p50"]).toEqual({
      medianMs: 15,
      p50Ms: 15,
      p95Ms: 25,
      class: "production",
      gate: true,
    });
  });
});
