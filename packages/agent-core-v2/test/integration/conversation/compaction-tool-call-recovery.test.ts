import { call, say, think, withUsage } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { recordingTelemetry, type TelemetryRecord } from '../../app/telemetry/stubs';
import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const records: TelemetryRecord[] = [];
const test = base.extend<TestkitAgentFixtures>(
  testkitAgentFixtures({ telemetry: recordingTelemetry(records) }),
);

test('rejects a tool-calling compaction response with short transitional text and resumes from the retried <summary> handoff', async ({
  agent,
  model,
}) => {
  records.length = 0;
  agent.configure({
    provider: {
      type: 'kimi',
      baseUrl: 'https://provider.example.test/v1',
      apiKey: 'test-key',
      model: 'kimi-k2-turbo-preview',
    },
    modelCapabilities: {
      image_in: true,
      video_in: true,
      audio_in: false,
      thinking: true,
      tool_use: true,
      maxContextSize: 200_000,
    },
    tools: ['Read'],
  });
  await agent.restorePersisted();

  model.script(
    withUsage({ input: 20_000, output: 120 }, say('Inspected deployment configuration.')),
    withUsage({ input: 8_000, output: 90 }, say('Resumed from clean summary.')),
  );
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Inspect the deployment docs.' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(
    expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }),
  );

  const nestedSummaryBody =
    'Deployment uses port 5295 and <details><summary>Menu</summary>items</details> widget.';
  model.lane('compaction').script(
    withUsage(
      { input: 20_500, output: 3_200 },
      think(
        'Let me read DESIGN.md first before summarizing.',
        call('Read', { path: 'DESIGN.md' }, { id: 'call_compact_read', text: '我先查一下：' }),
      ),
    ),
    withUsage(
      { input: 20_700, output: 450 },
      think(
        'Tools are disabled during compaction; writing summary now.',
        say(`<summary>\n${nestedSummaryBody}\n</summary>`),
      ),
    ),
  );

  const compacted = agent.once('compaction.completed');
  await agent.rpc.beginCompaction({});
  await compacted;

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Continue with the deployment check.' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(
    expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }),
  );

  const compactions = model.requests('compaction');
  expect(compactions).toHaveLength(2);
  expect(compactions[1]!.view.messages.slice(0, compactions[0]!.view.messages.length)).toEqual(
    compactions[0]!.view.messages,
  );
  expect(compactions[1]!.view.messages.slice(compactions[0]!.view.messages.length).map((m) => m.role)).toEqual([
    'assistant',
    'tool',
  ]);
  expect(compactions[1]!.view.messages.at(-1)!.callId).toBe('call_compact_read');
  expect(compactions[1]!.view.messages.at(-1)!.text).toContain('Tool execution is disabled during context compaction');

  const resumedRequest = model.requests('main')[1]!;
  const resumedUserTexts = resumedRequest.texts('user').join('\n');
  expect(resumedUserTexts).toContain(nestedSummaryBody);
  expect(resumedUserTexts).not.toContain('<summary>\n');
  expect(resumedUserTexts).not.toContain('我先查一下：');

  expect(records).toContainEqual({
    event: 'compaction_finished',
    properties: expect.objectContaining({
      source: 'manual',
      retry_count: 1,
      summary_chars: nestedSummaryBody.length,
    }),
  });
});
