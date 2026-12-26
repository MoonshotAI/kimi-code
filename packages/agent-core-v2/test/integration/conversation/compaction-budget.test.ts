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
  { scenario: 'borrows space for the latest reply and pending prompt', summaryChars: 8_500, retryChars: undefined },
  { scenario: 'summarizes the latest reply when the handoff exceeds the window', summaryChars: 19_000, retryChars: 0 },
  { scenario: 'protects pending input even when the second summary is long', summaryChars: 19_000, retryChars: 28_000 },
])('$scenario', async ({ summaryChars, retryChars }, { agent, model }) => {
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
  const latest = `latest reply ${'r'.repeat(16_000)}`;
  model.script(
    withUsage({ input: 20_300, output: 50 }, say('first reply')),
    withUsage({ input: 22_400, output: 5_600 }, say(latest)),
    say('next file read'),
  );
  await prompt('initial request');
  await prompt('read a file');

  const fallback = retryChars !== undefined;
  const firstSummary = `first summary ${'s'.repeat(summaryChars)}`;
  const finalSummary = `Summary including the latest reply. ${'s'.repeat(retryChars ?? 0)}`.trim();
  model.lane('compaction').script(say(firstSummary));
  if (fallback) model.lane('compaction').script(say(finalSummary));
  const pending = 'please read the next file';
  await prompt(pending);

  const summaries = model.requests('compaction');
  expect(summaries).toHaveLength(fallback ? 2 : 1);
  expect(summaries[0]!.texts('assistant')).not.toContain(latest);
  expect(summaries[1]?.texts('assistant').includes(latest) ?? false).toBe(fallback);
  const request = model.requests('main').at(-1)!;
  const userText = request.texts('user').join('\n');
  expect(request.texts('user').at(-1)).toContain(pending);
  expect(userText).toContain(fallback ? finalSummary : firstSummary);
  expect(request.texts('assistant').includes(latest)).toBe(!fallback);
  await agent.expectResumeMatches();
});
