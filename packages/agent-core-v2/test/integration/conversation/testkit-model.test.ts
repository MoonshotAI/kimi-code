import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { call, held, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { Emitter } from '#/_base/event';
import { IFlagService } from '#/app/flag/flag';
import { IAgentLoopService } from '#/agent/loop/loop';
import { READ_MEDIA_MERGED_FLAG_ID } from '#/agent/media/flag';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { stubFlag } from '../../app/flag/stubs';
import {
  InMemoryWireRecordPersistence,
  appService,
  createTestAgent,
  permissionModeServices,
  testkitAgentFixtures,
  wireRecordPersistenceServices,
  type TestkitAgentFixtures,
} from '../../harness';

const test = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

const completed = expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) });

test('drives the engine from the shared testkit script and reads the request the provider sent', async ({ agent, model }) => {
  model.script(say('Hello from the agent.'), say('I remember.'));
  for (const question of ['Hello', 'Do you remember?']) {
    await agent.rpc.prompt({ input: [{ type: 'text', text: question }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
  }
  const requests = model.requests('main');
  expect(requests).toHaveLength(2);
  expect(requests[1]!.view.messages.map(({ role, text }) => ({ role, text }))).toEqual([
    { role: 'user', text: 'Hello' },
    { role: 'assistant', text: 'Hello from the agent.' },
    { role: 'user', text: 'Do you remember?' },
  ]);
});

test('holds the provider stream at a named point until the test releases it', async ({ agent, model }) => {
  model.script(held('after-first-chunk', say(['Hel', 'lo']), 1), say('Still here.'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Hi' }] });
  await model.hold('after-first-chunk').reached();
  expect(model.requests('main')[0]!.state).toBe('held');
  model.hold('after-first-chunk').release();
  expect(await agent.untilTurnEnd()).toContainEqual(completed);
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'Again' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);
  expect(model.requests('main')[1]!.texts('assistant')).toEqual(['Hello']);
});

const visionCapabilities = {
  image_in: true,
  video_in: true,
  tool_use: true,
  thinking: false,
  maxContextSize: 1_000_000,
};

const mergedTest = base.extend<TestkitAgentFixtures>(
  testkitAgentFixtures(appService(IFlagService, stubFlag((id) => id === READ_MEDIA_MERGED_FLAG_ID))),
);

mergedTest('starts a merged session without ReadMediaFile in wire tools', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  model.script(say('ready'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const request = model.requests('main')[0]!;
  expect(request.tools).not.toContain('ReadMediaFile');
  expect(request.tools).toContain('Read');
  expect(request.view.tools.find((tool) => tool.name === 'Read')?.description)
    .toContain('an image, or a video file');
  expect(agent.get(IAgentToolRegistryService).resolve('ReadMediaFile')).toBeDefined();
});

mergedTest('keeps Read text-only in wire tools when ReadMediaFile is disabled by tool policy', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  agent.get(IAgentLoopService).update({ disallowedTools: ['ReadMediaFile'] });
  model.script(say('ready'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const request = model.requests('main')[0]!;
  expect(request.tools).not.toContain('ReadMediaFile');
  expect(request.tools).toContain('Read');
  expect(request.view.tools.find((tool) => tool.name === 'Read')?.description)
    .toContain('Read a UTF-8 or UTF-16 text file');
  expect(JSON.stringify(request.view.tools.find((tool) => tool.name === 'Read')?.parameters))
    .toContain('Path to a text file');
});

let mergedFlag = false;
const mergedFlagChanges = new Emitter<void>();
const flippingTest = base.extend<TestkitAgentFixtures>(
  testkitAgentFixtures(
    permissionModeServices('yolo'),
    appService(IFlagService, {
      ...stubFlag(() => mergedFlag),
      onDidChangeFlags: mergedFlagChanges.event,
    }),
  ),
);

flippingTest('hard-switches Read schema and ReadMediaFile visibility on flag flips while keeping the frozen baseline and executor', async ({ agent, model }) => {
  mergedFlag = false;
  agent.configure({ modelCapabilities: visionCapabilities });
  const tempDir = mkdtempSync(join(tmpdir(), 'read-media-merged-'));
  try {
    const notePath = join(tempDir, 'note.txt');
    writeFileSync(notePath, 'hello\n');

    model.script(say('first turn'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    const first = model.requests('main')[0]!;
    expect(first.tools).toContain('ReadMediaFile');
    expect(first.view.tools.find((tool) => tool.name === 'Read')?.description)
      .toContain('Read a UTF-8 or UTF-16 text file');
    expect(JSON.stringify(first.view.tools.find((tool) => tool.name === 'Read')?.parameters))
      .toContain('Path to a text file');

    mergedFlag = true;
    mergedFlagChanges.fire();
    model.expectCacheBreak('read_media_merged ON rewrites Read schema and filters ReadMediaFile from tools', { at: 'header' });
    model.script(call('Read', { path: notePath }), say('read via Read'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'read note' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    const second = model.requests('main')[1]!;
    expect(second.tools).not.toContain('ReadMediaFile');
    expect(second.view.tools.find((tool) => tool.name === 'Read')?.description)
      .toContain('an image, or a video file');
    expect(JSON.stringify(second.view.tools.find((tool) => tool.name === 'Read')?.parameters))
      .toContain('Path to a text, image, or video file');
    expect(second.rawBody).not.toContain('has an update, but the update is not applied');
    expect(second.remindersSinceReply.join('\n')).not.toContain('read_media_merged');
    expect(agent.get(IAgentToolRegistryService).resolve('ReadMediaFile')).toBeDefined();
    expect(model.requests('main')[2]!.texts('tool').join('\n')).toContain('hello');

    mergedFlag = false;
    mergedFlagChanges.fire();
    model.expectCacheBreak('read_media_merged OFF restores text Read schema and ReadMediaFile from the frozen baseline', { at: 'header' });
    model.script(call('ReadMediaFile', { path: notePath }), say('ReadMediaFile still callable'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'check media tool' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    const third = model.requests('main')[3]!;
    expect(third.tools).toContain('ReadMediaFile');
    expect(third.view.tools.find((tool) => tool.name === 'Read')?.description)
      .toContain('Read a UTF-8 or UTF-16 text file');
    expect(JSON.stringify(third.view.tools.find((tool) => tool.name === 'Read')?.parameters))
      .toContain('Path to a text file');
    expect(third.rawBody).not.toContain('has an update, but the update is not applied');
    expect(third.remindersSinceReply.join('\n')).not.toContain('read_media_merged');
    expect(model.requests('main')[4]!.texts('tool').join('\n'))
      .toContain('is a text file. Use Read to read text files.');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('rewrites Read schema and omits ReadMediaFile without bogus tool update warnings on cold session resume', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  model.script(say('before resume'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'start session' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const initial = model.requests('main')[0]!;
  expect(initial.tools).toContain('ReadMediaFile');
  expect(initial.view.tools.find((tool) => tool.name === 'Read')?.description)
    .toContain('Read a UTF-8 or UTF-16 text file');

  const persistence = new InMemoryWireRecordPersistence(await agent.persistedWireRecords());
  const resumed = createTestAgent(
    wireRecordPersistenceServices(persistence),
    appService(IFlagService, stubFlag((id) => id === READ_MEDIA_MERGED_FLAG_ID)),
    { model },
  );
  try {
    resumed.configure({ modelCapabilities: visionCapabilities });
    await resumed.restorePersisted();
    model.expectCacheBreak('cold resume with read_media_merged ON rewrites Read schema and hides ReadMediaFile', { at: 'header' });
    model.script(say('after resume'));
    await resumed.rpc.prompt({ input: [{ type: 'text', text: 'continue session' }] });
    expect(await resumed.untilTurnEnd()).toContainEqual(completed);

    const resumedRequest = model.requests('main')[1]!;
    expect(resumedRequest.tools).not.toContain('ReadMediaFile');
    expect(resumedRequest.view.tools.find((tool) => tool.name === 'Read')?.description)
      .toContain('an image, or a video file');
    expect(JSON.stringify(resumedRequest.view.tools.find((tool) => tool.name === 'Read')?.parameters))
      .toContain('Path to a text, image, or video file');
    expect(resumedRequest.rawBody).not.toContain('has an update, but the update is not applied');
  } finally {
    await resumed.dispose();
  }
});

test('refuses the built-in mock API on an agent driven by the testkit model', ({ agent }) => {
  const refused = /belongs to the built-in harness model, but this agent uses the testkit model/;
  expect(() => agent.mockNextResponse({ type: 'text', text: 'ignored' })).toThrow(refused);
  expect(() => agent.llmCalls).toThrow(refused);
  expect(() => agent.lastLlmInput()).toThrow(refused);
  expect(() => agent.llmInputs()).toThrow(refused);
});

base('fails an engine test that leaves a scripted reply unused', async (context) => {
  const fixtures = testkitAgentFixtures();
  const run = fixtures.model(context, async (model) => {
    await fixtures.agent({ model }, async () => {
      model.script(say('never requested'));
    });
  });
  await expect(run).rejects.toThrow(/lane "main" has 1 unused step\(s\)/);
});

base('fails an engine test that leaves a reached hold unreleased', async (context) => {
  const fixtures = testkitAgentFixtures();
  const run = fixtures.model(context, async (model) => {
    await fixtures.agent({ model }, async (agent) => {
      model.script(held('forgotten', say('late')));
      await agent.rpc.prompt({ input: [{ type: 'text', text: 'go' }] });
      await model.hold('forgotten').reached();
    });
  });
  await expect(run).rejects.toThrow(/hold "forgotten" was reached by request #0 but never released, failed, or cut/);
});
