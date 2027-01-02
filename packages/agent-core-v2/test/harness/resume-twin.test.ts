import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createTestHome } from '@moonshot-ai/testkit/fixtures';
import { createFakeModel, say } from '@moonshot-ai/testkit/model';
import { expect, test, vi, type TestContext } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { IConfigService } from '#/app/config/config';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import type { WireRecord } from '#/wire/record';

import { hostEnvironmentServices, InMemoryWireRecordPersistence, wireRecordPersistenceServices, type AgentTestContext } from './agent';
import { testkitAgentFixtures } from './testkit';
import { shapeTool, toolResultCombinations } from './toolResultShapes';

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

test('says when only the resumed agent ran a compaction before the request it compares', async (context) => {
  const window = 100_000;
  const persistence = new InMemoryWireRecordPersistence();
  const fixtures = testkitAgentFixtures({ persistence });
  const run = fixtures.model(context, async (model) => {
    await fixtures.agent({ model }, async (agent) => {
      for (const prompt of [PROMPT, 'Draft the change log']) {
        model.script(say(REPLY));
        await agent.rpc.prompt({ input: [{ type: 'text', text: prompt }] });
        await agent.untilTurnEnd();
      }
      agent.configure({ modelCapabilities: { maxContextSize: window }, preserveProfile: true });
      persistence.rewrite(
        persistence.records.map((record) => {
          if (record.type !== 'context.append_loop_event') return record;
          const event = record['event'] as { type?: string; usage?: unknown };
          if (event.type !== 'step.end' || event.usage === undefined) return record;
          return {
            ...record,
            event: {
              ...event,
              usage: { inputOther: window - 1, output: 1, inputCacheRead: 0, inputCacheCreation: 0 },
            },
          } as WireRecord;
        }),
      );
    });
  });
  await expect(run).rejects.toThrow(/^The agent resumed from the wire breaks the prompt cache that the live agent keeps: messages\[2\] [^\n]* Only the resumed agent ran a compaction before that request\.\n/);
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

for (const route of ['resume', 'fork'] as const) {
  test.for([true, false])(`${route} keeps the test's project instruction reminders set to %s`, async (enableSpContextReminders, context) => {
    const home = await createTestHome('project-instructions');
    context.onTestFinished(() => home.remove());
    const fixtures = testkitAgentFixtures({ cwd: home.workspace, enableSpContextReminders }, hostEnvironmentServices(home.home));
    const rule = 'Include a circuit diagram with every change.';

    await fixtures.model(context, async (model) => {
      await fixtures.agent({ model }, async (source) => {
        model.script(say(REPLY), say('Updated.'));
        await source.rpc.prompt({ input: [{ type: 'text', text: PROMPT }] });
        await source.untilTurnEnd();
        expect(model.requests('main')[0]!.rawBody).not.toContain(rule);

        await writeFile(join(home.workspace, 'AGENTS.md'), rule);
        const next = route === 'resume' ? await source.resumeFromWire() : await source.forkFromWire({ model });
        try {
          await next.rpc.prompt({ input: [{ type: 'text', text: 'Update the notes.' }] });
          await next.untilTurnEnd();
          const requests = model.requests('main');
          expect(requests).toHaveLength(2);
          expect(requests[1]!.remindersSinceReply.some(text => text.includes(rule))).toBe(enableSpContextReminders);
        } finally {
          await next.dispose();
        }
      });
    });
  });
}

test('keeps the tools a test registered when the agent resumes from the wire a second time', async (context) => {
  const tool = shapeTool('Shape', toolResultCombinations());
  await closeAfterOneTurn(context, async (agent) => {
    agent.get(IAgentToolRegistryService).register(tool);
    const first = await agent.resumeFromWire();
    try {
      const second = await first.resumeFromWire();
      try {
        expect(second.get(IAgentToolRegistryService).resolve('Shape')).toBe(tool);
      } finally {
        await second.dispose();
      }
    } finally {
      await first.dispose();
    }
  });
});

test('forks at the requested turn from its own copy of the wire when the test supplies the wire store', async (context) => {
  const persistence = new InMemoryWireRecordPersistence();
  const fixtures = testkitAgentFixtures(wireRecordPersistenceServices(persistence));
  await fixtures.model(context, async (model) => {
    await fixtures.agent({ model }, async (agent) => {
      model.script(say('First.'), say('Second.'));
      for (const text of ['first question', 'second question']) {
        await agent.rpc.prompt({ input: [{ type: 'text', text }] });
        await agent.untilTurnEnd();
      }
      const sourceRecords = persistence.records.length;
      const forkModel = createFakeModel();
      forkModel.script(say('Third.'));
      const fork = await agent.forkFromWire({ model: forkModel, turnIndex: 0 });
      try {
        expect(JSON.stringify(fork.get(IAgentLoopService).messages())).not.toContain('second question');
        await fork.rpc.prompt({ input: [{ type: 'text', text: 'third question' }] });
        await fork.untilTurnEnd();
        expect(fork.snapshots.entries.some((entry) => entry.type === '[wire]' && entry.event === 'turn.ended')).toBe(true);
        expect(persistence.records).toHaveLength(sourceRecords);
      } finally {
        await fork.dispose();
        await forkModel.close();
      }
    });
  });
});
