import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { say } from '@moonshot-ai/testkit/model';
import { expect, test, vi, type TestContext } from 'vitest';

import { IConfigService } from '#/app/config/config';
import { IProviderCatalogService } from '#/provider-catalog/providerCatalogService';
import type { WireRecord } from '#/wire/record';

import { InMemoryWireRecordPersistence, type AgentTestContext } from './agent';
import { testkitAgentFixtures } from './testkit';

const PROMPT = 'Draft the release notes';
const REPLY = 'Drafted.';

async function closeAfterOneTurn(
  context: TestContext,
  afterTurn: (agent: AgentTestContext, persistence: InMemoryWireRecordPersistence) => Promise<void> | void,
): Promise<void> {
  const persistence = new InMemoryWireRecordPersistence();
  const fixtures = testkitAgentFixtures({ persistence });
  await fixtures.model(context, async (model) => {
    await fixtures.agent({ model }, async (agent) => {
      model.script(say(REPLY));
      await agent.rpc.prompt({ input: [{ type: 'text', text: PROMPT }] });
      await agent.untilTurnEnd();
      await afterTurn(agent, persistence);
    });
  });
}

function rewriteText(persistence: InMemoryWireRecordPersistence, from: string, to: string): void {
  persistence.rewrite(persistence.records.map((record) => JSON.parse(JSON.stringify(record).replaceAll(from, to)) as WireRecord));
}

test('fails the test when the agent resumed from the wire changes a prefix the live agent keeps sending', async (context) => {
  const run = closeAfterOneTurn(context, (_agent, persistence) => {
    rewriteText(persistence, PROMPT, 'Draft the change log');
  });
  await expect(run).rejects.toThrow(/^The agent resumed from the wire breaks the prompt cache that the live agent keeps: messages\[1\] user changed from …[^\n]*"Draft the release notes"\} to …[^\n]*"Draft the change log"\}\. The live agent's next request keeps every segment of its last request \(#0\); the resumed agent's keeps \d+\.\n/);
});

test('passes a test that declares the break it reproduces', async (context) => {
  const run = closeAfterOneTurn(context, (agent, persistence) => {
    agent.expectResumeBreak('the wire log keeps a different first prompt');
    rewriteText(persistence, PROMPT, 'Draft the change log');
  });
  await expect(run).resolves.toBeUndefined();
});

test('fails a declared break once the resumed agent keeps the prefix, so the fix removes the declaration', async (context) => {
  const run = closeAfterOneTurn(context, (agent) => {
    agent.expectResumeBreak('a bug that is fixed');
  });
  await expect(run).rejects.toThrow('expectResumeBreak("a bug that is fixed") was declared, but the resume check found no break. Remove the declaration.');
});

test('passes when the agents differ only in content the live agent has not sent yet, and reports what differs', async (context) => {
  const dir = await mkdtemp(join(tmpdir(), 'resume-check-report-'));
  const report = join(dir, 'report.jsonl');
  vi.stubEnv('RESUME_CHECK_REPORT_FILE', report);
  try {
    const run = closeAfterOneTurn(context, (_agent, persistence) => {
      rewriteText(persistence, REPLY, 'Drafted twice.');
    });
    await expect(run).resolves.toBeUndefined();
    const entries = (await readFile(report, 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as unknown);
    expect(entries).toEqual([
      expect.objectContaining({
        outcome: 'compared',
        breaks: [],
        tail: expect.objectContaining({
          firstDifferentMessage: { index: 1, live: `assistant: ${REPLY}`, resumed: 'assistant: Drafted twice.' },
        }),
      }),
    ]);
  } finally {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
});

test('fails the test when neither agent can send a request after the prompt, and says how the live turn ended', async (context) => {
  const run = closeAfterOneTurn(context, async (agent) => {
    await agent.get(IConfigService).replace('providers', {});
    agent.get(IProviderCatalogService).resync();
  });
  await expect(run).rejects.toThrow(/^After the resume check's prompt, neither the live agent nor the resumed agent sent a main request, so there is nothing to compare: the live agent's turn ended failed \(.+\)\./);
});

test('needs a reason to opt out of the resume check or to expect a break', async (context) => {
  await closeAfterOneTurn(context, (agent) => {
    expect(() => agent.skipResumeCheck(' ')).toThrow('skipResumeCheck(reason) needs the reason this test cannot compare a resumed agent');
    expect(() => agent.expectResumeBreak('')).toThrow('expectResumeBreak(reason) needs the bug that makes the resumed agent break the prompt cache');
  });
});
