import { join } from 'node:path';

import { KapClient, KapTrace, writeKapReport } from '@moonshot-ai/testkit/kap';
import type { FakeModel } from '@moonshot-ai/testkit/model';
import type { Use } from '@moonshot-ai/testkit/vitest';
import { afterAll, type TestContext } from 'vitest';

import type { ScenarioFixtures } from './scenario';

const target = process.env['TESTKIT_V1_ORIGIN'];
const traces: KapTrace[] = [];

export interface V1Case {
  readonly kap: KapClient;
  readonly workspace: string;
  readonly model?: FakeModel;
  readonly turnTimeoutMs?: number;
}

type Fixture = (context: ScenarioFixtures & TestContext, use: Use<V1Case>) => Promise<void>;

async function exercise(task: TestContext['task'], context: V1Case, use: Use<V1Case>): Promise<void> {
  const { kap } = context;
  const trace = new KapTrace(task.name, () => task.result?.state);
  traces.push(trace);
  kap.trace = trace;
  try {
    await kap.rest.get('/api/v1/meta');
    await use(context);
  } finally {
    if (!context.model) await kap.closeSockets();
    kap.trace = undefined;
  }
}

export const v1Fixture: Fixture = target === undefined
  ? async ({ task, kap, model }, use) => exercise(task, { kap, model, workspace: kap.home.workspace }, use)
  : async ({ task }, use) => {
      const workspace = process.env['TESTKIT_V1_CWD'] ?? process.cwd();
      const turnTimeoutMs = 120_000;
      const kap = new KapClient({ origin: () => target, token: () => process.env['TESTKIT_V1_TOKEN'] ?? '' }, { workspace, idleTimeoutMs: turnTimeoutMs });
      try {
        await exercise(task, { kap, workspace, turnTimeoutMs }, use);
      } finally {
        await Promise.all(kap.createdSessionIds.map(id => kap.rest.post('/api/v1/sessions/' + encodeURIComponent(id) + ':archive')));
      }
    };

afterAll(async () => {
  if (!traces.length) return;
  const parent = process.env['TESTKIT_V1_REPORT_DIR'] ?? join(import.meta.dirname, '../../../reports/kap-v1');
  const report = await writeKapReport(parent, traces);
  process.stdout.write('KAP case report ' + report + '\n');
});
