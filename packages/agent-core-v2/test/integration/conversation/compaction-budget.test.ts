import { nodeShellCommand } from '@moonshot-ai/testkit/fixtures';
import { batch, call, finishWith, httpError, say, withUsage } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { makeHookRunner } from '../../features/externalHooks/runner-stub';
import { testkitAgentFixtures, type TestkitAgentFixtures } from '../../harness';
import { stubNativeTool } from '../../tools/fixtures/execute-tool';
import { IAgentToolRegistryService } from '#/index';

const projectRules = 'project rules '.repeat(140);

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures({
  hookEngine: makeHookRunner([{
    event: 'UserPromptSubmit',
    matcher: '.*',
    command: nodeShellCommand(`process.stdout.write(${JSON.stringify(projectRules)})`),
    timeout: 5,
  }]),
}));

const config = {
  provider: { type: 'kimi', model: 'kimi-code', apiKey: 'test-key', baseUrl: 'https://api.example/v1' },
  modelCapabilities: {
    image_in: true, video_in: true, audio_in: false, thinking: true, tool_use: true, maxContextSize: 262_144,
  },
} as const;

test.for([
  { scenario: 'keeps the step out of the summary when it fits', summaryChars: 300, keepStep: true, latestChars: 18_500, pendingChars: 0 },
  { scenario: 'keeps the step and pending input even if the summary exceeds the estimate', summaryChars: 65_000, keepStep: true, latestChars: 16_000, pendingChars: 0 },
  { scenario: 'summarizes a step that would crowd out pending input', summaryChars: 19_000, keepStep: false, latestChars: 60_000, pendingChars: 0 },
  { scenario: 'excerpts oversized pending input after summarizing the step', summaryChars: 20_000, keepStep: false, latestChars: 2_000, pendingChars: 68_000 },
])('$scenario', async ({ summaryChars, keepStep, latestChars, pendingChars }, { agent, model }) => {
  agent.configure(config);
  agent.kimiConfig = { ...agent.kimiConfig, loopControl: { reservedContextSize: 262_144 - 40_000 } };
  const prompt = async (text: string) => {
    await agent.rpc.prompt({ input: [{ type: 'text', text }] });
    expect(await agent.untilTurnEnd()).toContainEqual(
      expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) }),
    );
  };
  const latest = `latest reply ${'r'.repeat(latestChars)}`;
  model.script(
    withUsage({ input: 20_300, output: 50 }, say('first reply')),
    withUsage({ input: 36_400, output: 5_600 }, say(latest)),
    say('next file read'),
  );
  await prompt('initial request');
  await prompt('read a file');

  const summary = `Summary of earlier work. ${'s'.repeat(summaryChars)}`;
  model.lane('compaction').script(say(summary));
  const pendingHead = 'please read the next file';
  const pending = pendingChars > 0 ? `${pendingHead} ${'p'.repeat(pendingChars)} TAIL_END` : pendingHead;
  await prompt(pending);

  const summaries = model.requests('compaction');
  expect(summaries).toHaveLength(1);
  expect(summaries[0]!.texts('assistant').includes(latest)).toBe(!keepStep);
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

function seedLongConversation(agent: TestkitAgentFixtures['agent']) {
  agent.configure(config);
  agent.kimiConfig = { ...agent.kimiConfig, loopControl: { reservedContextSize: 262_144 - 40_000 } };
  agent.appendExchange(1, 'initial request', 'first reply', 100_000);
  const latest = `latest reply ${'r'.repeat(65_000)}`;
  agent.appendExchange(2, 'read a file', latest, 220_000);
  return latest;
}

const pendingInstruction = 'Do not edit any files. Only list the affected APIs.';

test('sends the pending instruction with the project rules when the summary leaves room', async ({ agent, model }) => {
  seedLongConversation(agent);
  const summary = 'Read a file and reported the findings.';
  model.lane('compaction').script(say(summary));
  model.script(say('Only the public API changed.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: pendingInstruction }] });
  expect(await agent.untilTurnEnd()).toContainEqual(expect.objectContaining({
    event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }),
  }));
  expect(model.requests('compaction')).toHaveLength(1);
  const requests = model.requests('main');
  expect(requests).toHaveLength(1);
  const userText = requests[0]!.texts('user').join('\n');
  expect(userText).toContain(summary);
  expect(userText).toContain(projectRules.trim());
  expect(userText).toContain(pendingInstruction);
});

test('keeps the original history if the summary would silently discard pending input', async ({ agent, model }) => {
  const latest = seedLongConversation(agent);
  model.lane('compaction').script(say('s'.repeat(65_000)));
  await agent.rpc.prompt({ input: [{ type: 'text', text: pendingInstruction }] });
  const events = await agent.untilTurnEnd();
  expect(events).toContainEqual(expect.objectContaining({
    event: 'turn.ended',
    args: expect.objectContaining({
      reason: 'failed',
      error: expect.objectContaining({ code: 'compaction.failed' }),
    }),
  }));
  expect(model.requests('compaction')).toHaveLength(1);
  expect(model.requests('main')).toHaveLength(0);
  expect(agent.compactHistory().map(entry => entry.text)).toContain(latest);
  expect(agent.compactHistory().at(-1)?.text).toContain(projectRules.trim());
  expect(agent.compactHistory().at(-1)?.text).toContain(pendingInstruction);
});

test('keeps the first user request when the latest reply competes for space and the summary input shrinks', async ({ agent, model }) => {
  agent.configure({ ...config, tools: ['Read'] });
  agent.kimiConfig = { ...agent.kimiConfig, loopControl: { reservedContextSize: 50_000 } };
  const first = `Only inspect these files. ${'q'.repeat(540_000)}`;
  const latest = `Latest findings ${'r'.repeat(64_000)}`;
  agent.appendExchange(1, first, 'started', 191_000);
  agent.appendExchange(2, 'a'.repeat(110_000), latest, 252_000);
  model.lane('compaction').script(finishWith('truncated', say('Partial summary.')), say('Earlier findings.'));
  model.script(say('Done.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'What changed?' }] });
  await agent.untilTurnEnd();

  const summaries = model.requests('compaction');
  expect(summaries).toHaveLength(2);
  expect(summaries[0]!.texts('user')).toContain(first);
  expect(summaries[1]!.texts('user')).not.toContain(first);
  expect(summaries[1]!.texts('assistant')).toContain(latest);
  expect(model.requests('main')[0]!.texts('user')).toContain(first);
  expect(model.requests('main')[0]!.texts('assistant')).not.toContain(latest);
  await agent.expectResumeMatches();
});

test('answers the next message after large tool results when the provider finds the first summary request too long', async ({ agent, model }) => {
  agent.configure({ ...config, tools: ['ReadLog'] });
  agent.get(IAgentToolRegistryService).register(stubNativeTool<{ path: string }>({
    name: 'ReadLog',
    description: 'Read a log file.',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    execute: ({ args }) => ({ output: `${args.path}: ${'cargo waits at the dock. '.repeat(1_600)}` }),
  }));
  await agent.rpc.setPermission({ mode: 'yolo' });
  const tooLong = httpError(400, { type: 'invalid_request_error', message: 'Invalid request: Your request exceeded model token limit: 32768 (requested: 33012)' });
  const question = 'Which log is newer?';
  model.script(
    batch(call('ReadLog', { path: 'east.log' }), call('ReadLog', { path: 'west.log' })),
    say('Both logs say the cargo waits.'),
    tooLong,
    say('The west log is newer.'),
  );
  model.expectCacheBreak('the provider rejected the summary request as too long, so the retry is shorter', { at: 'history' });
  model.lane('compaction').script(tooLong, say('Read both logs.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Read east.log and west.log.' }] });
  await agent.untilTurnEnd();
  await agent.rpc.prompt({ input: [{ type: 'text', text: question }] });
  const events = await agent.untilTurnEnd();

  const sizes = model.requests('compaction').map((request) => JSON.stringify(request.view.messages).length);
  expect(sizes, 'a second summary request follows the rejected one').toHaveLength(2);
  expect(sizes[1], 'the second summary request is shorter').toBeLessThan(sizes[0]!);
  expect(events).toContainEqual(expect.objectContaining({
    event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }),
  }));
  expect(model.requests('main').at(-1)!.texts('user').at(-1)).toContain(question);
  await agent.expectResumeMatches();
});
