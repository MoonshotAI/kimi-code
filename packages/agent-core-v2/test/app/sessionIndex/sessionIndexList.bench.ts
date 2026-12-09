#!/usr/bin/env bun
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import {
  ScopeActivation,
  _clearScopedRegistryForTests,
  registerScopedService,
} from "#/_base/di/scope";
import { createScopedTestHost, stubPair } from "#/_base/di/test";
import { ILogService } from "#/_base/log/log";
import { encodeWorkDirKey } from "#/_base/utils/workdir-slug";
import { IBootstrapService } from "#/app/bootstrap/bootstrap";
import { IConfigService } from "#/app/config/config";
import { LifecycleScope } from "#/app/scopes";
import { ISessionIndex, ISessionIndexMirror } from "#/app/sessionIndex/sessionIndex";
import { FileSessionIndex } from "#/app/sessionIndex/sessionIndexService";
import { ITelemetryService, noopTelemetryService } from "#/app/telemetry/telemetry";
import { JsonAtomicDocumentStore } from "#/persistence/backends/node-fs/atomicDocumentStore";
import { FileStorageService } from "#/persistence/backends/node-fs/fileStorageService";
import { DATABASE_SECTION } from "#/persistence/configSection";
import { IAtomicDocumentStore } from "#/persistence/interface/atomicDocumentStore";
import { IQueryStore } from "#/persistence/interface/queryStore";
import { IFileSystemStorageService } from "#/persistence/interface/storage";

import { stubLog } from "../../_base/log/stubs";
import { stubQueryStore } from "../../persistence/interface/stubs";
import { stubBootstrap } from "../bootstrap/stubs";
import { stubConfigService } from "../config/stubs";
import { stubSessionIndexMirror } from "./stubs";

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].toSorted((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index]!;
}

const sessions = Number(process.env['KIMI_BENCH_W4_SESSIONS'] ?? "2000");
const iterations = Number(process.env['KIMI_BENCH_W4_ITERATIONS'] ?? "20");
const homeDir = await mkdtemp(join(tmpdir(), "kimi-session-list-bench-"));
const workspaceId = encodeWorkDirKey("/home/user/repo");
const sessionsDir = join(homeDir, "sessions");

for (let batch = 0; batch < sessions; batch += 100) {
  for (let index = batch; index < Math.min(batch + 100, sessions); index += 1) {
    const sessionDir = join(sessionsDir, workspaceId, `s${index}`, "session-meta");
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      join(sessionDir, "state.json"),
      JSON.stringify({
        title: `session ${index}`,
        createdAt: 1_700_000_000_000 + index,
        updatedAt: 1_700_000_000_000 + index,
      }),
    );
  }
}

_clearScopedRegistryForTests();
registerScopedService(
  LifecycleScope.App,
  ISessionIndex,
  FileSessionIndex,
  ScopeActivation.OnDemand,
  "sessionIndex",
);
const fileStorage = new FileStorageService(homeDir);
const host = createScopedTestHost([
  stubPair(IFileSystemStorageService, fileStorage),
  stubPair(IAtomicDocumentStore, new JsonAtomicDocumentStore(fileStorage)),
  stubPair(IBootstrapService, stubBootstrap(homeDir)),
  stubPair(IQueryStore, stubQueryStore()),
  stubPair(ISessionIndexMirror, stubSessionIndexMirror()),
  stubPair(IConfigService, stubConfigService({ [DATABASE_SECTION]: { base: false } })),
  stubPair(ITelemetryService, noopTelemetryService),
  stubPair(ILogService, stubLog()),
]);
const index = host.app.accessor.get(ISessionIndex);

await index.listRecent({ workspaceIds: [workspaceId], limit: 50 });
const samples: number[] = [];
for (let run = 0; run < iterations; run += 1) {
  const started = performance.now();
  const page = await index.listRecent({ workspaceIds: [workspaceId], limit: 50 });
  samples.push(performance.now() - started);
  if (page.items.length === 0) throw new Error("listRecent returned no sessions");
}

const p50 = percentile(samples, 50);
const p95 = percentile(samples, 95);
host.dispose();
_clearScopedRegistryForTests();
await rm(homeDir, { recursive: true, force: true });
process.stdout.write(
  `KIMI_BENCH_JSON:${JSON.stringify({
    workload: "W4",
    metrics: {
      "session.list.p50": { medianMs: p50, p50Ms: p50, p95Ms: p95 },
      "session.list.p95": { medianMs: p95, p50Ms: p50, p95Ms: p95 },
    },
  })}\n`,
);
