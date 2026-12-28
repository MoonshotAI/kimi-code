import { say, withUsage } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { makeHookRunner } from '../../features/externalHooks/runner-stub';
import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures({
  hookEngine: makeHookRunner([{
    event: 'UserPromptSubmit',
    matcher: '.*',
    command: 'node -e \'process.stdout.write("project rules ".repeat(140))\'',
    timeout: 5,
  }]),
}));

test.for([
  { scenario: 'keeps the step when the actual summary fits', summaryChars: 300, keepStep: true, latestChars: 18_500, pendingChars: 0 },
  { scenario: 'drops the step instead of borrowing space above the trigger', summaryChars: 8_500, keepStep: false, latestChars: 16_000, pendingChars: 0 },
  { scenario: 'protects pending input when the summary is long', summaryChars: 19_000, keepStep: false, latestChars: 16_000, pendingChars: 0 },
  { scenario: 'excerpts oversized pending input after dropping the step', summaryChars: 20_000, keepStep: false, latestChars: 2_000, pendingChars: 14_000 },
])('$scenario', async ({ summaryChars, keepStep, latestChars, pendingChars }, { agent, model }) => {
  agent.configure({
    provider: { type: 'kimi', model: 'kimi-code', apiKey: 'test-key', baseUrl: 'https://api.example/v1' },
    modelCapabilities: {
      image_in: true, video_in: true, audio_in: false, thinking: true, tool_use: true, maxContextSize: 32_768,
    },
  });
  const prompt = async (text: string) => {
    await agent.rpc.prompt({ input: [{ type: 'text', text }] });
    expect(await agent.untilTurnEnd()).toContainEqual(
      expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }),
    );
  };
  const latest = `latest reply ${'r'.repeat(latestChars)}`;
  model.script(
    withUsage({ input: 20_300, output: 50 }, say('first reply')),
    withUsage({ input: 22_400, output: 5_600 }, say(latest)),
    say('next file read'),
  );
  await prompt('initial request');
  await prompt('read a file');

  const summary = `Summary including the latest reply. ${'s'.repeat(summaryChars)}`;
  model.lane('compaction').script(say(summary));
  const pendingHead = 'please read the next file';
  const pending = pendingChars > 0 ? `${pendingHead} ${'p'.repeat(pendingChars)} TAIL_END` : pendingHead;
  await prompt(pending);

  const summaries = model.requests('compaction');
  expect(summaries).toHaveLength(1);
  expect(summaries[0]!.texts('assistant')).toContain(latest);
  const request = model.requests('main').at(-1)!;
  const userText = request.texts('user').join('\n');
  const expectedPendingParts =
    pendingChars > 0
      ? [pendingHead, 'TAIL_END', 'User input trimmed to fit context after compaction']
      : [pending];
  for (const part of expectedPendingParts) {
    expect(request.texts('user').at(-1)).toContain(part);
  }
  expect(userText).toContain(summary);
  expect(request.texts('assistant').includes(latest)).toBe(keepStep);
  await agent.expectResumeMatches();
});

test('keeps the original history if the summary would silently discard pending input', async ({ agent, model }) => {
  agent.configure({
    provider: { type: 'kimi', model: 'kimi-code', apiKey: 'test-key', baseUrl: 'https://api.example/v1' },
    modelCapabilities: {
      image_in: true, video_in: true, audio_in: false, thinking: true, tool_use: true, maxContextSize: 262_144,
    },
  });
  agent.kimiConfig = { ...agent.kimiConfig, loopControl: { reservedContextSize: 262_144 - 40_000 } };
  agent.appendExchange(1, 'initial request', 'first reply', 100_000);
  agent.appendExchange(2, 'read a file', 'latest reply', 220_000);
  model.lane('compaction').script(say('s'.repeat(65_000)));
  const pending = 'Do not edit any files. Only list the affected APIs.';
  await agent.rpc.prompt({ input: [{ type: 'text', text: pending }] });
  const events = await agent.untilTurnEnd();
  expect(events).toContainEqual(expect.objectContaining({
    event: 'turn.ended', args: expect.objectContaining({ reason: 'failed' }),
  }));
  expect(model.requests('compaction')).toHaveLength(1);
  expect(model.requests('main')).toHaveLength(0);
  expect(agent.compactHistory().map(entry => entry.text)).toContain('latest reply');
  expect(agent.compactHistory().at(-1)?.text).toContain(pending);
});
