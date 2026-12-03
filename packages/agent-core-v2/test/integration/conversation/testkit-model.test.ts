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

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

mergedTest('starts a merged session without ReadMediaFile in wire tools', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  model.script(say('ready'), say('still merged'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const request = model.requests('main')[0]!;
  expect(request.tools).not.toContain('ReadMediaFile');
  expect(request.tools).toContain('Read');
  expect(request.view.tools.find((tool) => tool.name === 'Read')?.description)
    .toContain('an image, or a video file');
  const baseline = agent.get(IAgentLoopService).baselineTools();
  expect(baseline.map((tool) => tool.name)).not.toContain('ReadMediaFile');
  expect(baseline.find((tool) => tool.name === 'Read')).toEqual(
    request.view.tools.find((tool) => tool.name === 'Read'),
  );
  expect(agent.get(IAgentLoopService).isReadMediaMerged()).toBe(true);
  expect(agent.get(IAgentToolRegistryService).resolve('ReadMediaFile')).toBeDefined();

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'next' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);
  expect(model.requests('main')[1]!.view.tools).toEqual(request.view.tools);
  expect(model.requests('main')[1]!.remindersSinceReply).toEqual([]);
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
  expect(request.remindersSinceReply.join('\n')).not.toContain('read_media_merged');
});

mergedTest('keeps ReadMediaFile in wire tools when Read is disabled by tool policy', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  agent.get(IAgentLoopService).update({ disallowedTools: ['Read'] });
  model.script(say('ready'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const request = model.requests('main')[0]!;
  expect(request.tools).toContain('ReadMediaFile');
  expect(request.tools).not.toContain('Read');
  expect(request.remindersSinceReply.join('\n')).not.toContain('read_media_merged');
});

mergedTest('freezes merged Read on a text-only model and uses it after switching to a vision model', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: { ...visionCapabilities, image_in: false, video_in: false } });
  model.script(say('text only'), say('vision now'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const first = model.requests('main')[0]!;
  expect(first.tools).toContain('Read');
  expect(first.tools).not.toContain('ReadMediaFile');
  expect(first.view.tools.find((tool) => tool.name === 'Read')?.description)
    .toContain('Read a UTF-8 or UTF-16 text file');

  agent.configureRuntimeModel({
    type: 'kimi',
    apiKey: 'test-key',
    baseUrl: 'https://api.example.test/v1',
    model: 'vision-model',
  }, visionCapabilities);
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'next' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const second = model.requests('main')[1]!;
  expect(second.tools).toContain('Read');
  expect(second.tools).not.toContain('ReadMediaFile');
  expect(second.view.tools.find((tool) => tool.name === 'Read')?.description)
    .toContain('an image, or a video file');
});

let mergedFlag = false;
const mergedFlagChanges = new Emitter<void>();
const flippingTest = base.extend<TestkitAgentFixtures>(
  testkitAgentFixtures(
    permissionModeServices('yolo'),
    appService(IFlagService, {
      ...stubFlag((id) => id === READ_MEDIA_MERGED_FLAG_ID && mergedFlag),
      onDidChangeFlags: mergedFlagChanges.event,
    }),
  ),
);

flippingTest('keeps frozen split tools and prompt cache on flag flips while reminding once to start a new session', async ({ agent, model }) => {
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

    mergedFlag = true;
    mergedFlagChanges.fire();
    model.script(call('ReadMediaFile', { path: notePath }), say('ReadMediaFile still callable'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'check media tool' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    const second = model.requests('main')[1]!;
    expect(second.view.tools).toEqual(first.view.tools);
    expect(second.remindersSinceReply.join('\n')).toContain('"read_media_merged" is now enabled');
    expect(second.remindersSinceReply.join('\n')).toContain('/new');
    expect(second.rawBody).not.toContain('has an updated description');
    expect(second.rawBody).not.toContain('has an update, but the update is not applied');
    expect(agent.get(IAgentLoopService).isReadMediaMerged()).toBe(false);
    expect(agent.get(IAgentToolRegistryService).resolve('ReadMediaFile')).toBeDefined();
    expect(model.requests('main')[2]!.texts('tool').join('\n'))
      .toContain('is a text file. Use Read to read text files.');

    model.script(say('no repeated reminder'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'again' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    expect(model.requests('main')[3]!.remindersSinceReply.join('\n')).not.toContain('read_media_merged');

    mergedFlag = false;
    mergedFlagChanges.fire();
    model.script(say('back to baseline'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'off again' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    const fourth = model.requests('main')[4]!;
    expect(fourth.view.tools).toEqual(first.view.tools);
    expect(fourth.remindersSinceReply.join('\n')).not.toContain('read_media_merged');
  } finally {
    mergedFlag = false;
    rmSync(tempDir, { recursive: true, force: true });
  }
});

flippingTest('keeps frozen merged Read executable on an ON to OFF flip while reminding once', async ({ agent, model }) => {
  mergedFlag = true;
  agent.configure({ modelCapabilities: visionCapabilities });
  const tempDir = mkdtempSync(join(tmpdir(), 'read-media-merged-'));
  try {
    const pngPath = join(tempDir, 'sample.png');
    writeFileSync(pngPath, PNG_BYTES);

    model.script(say('merged turn'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    const first = model.requests('main')[0]!;
    expect(first.tools).toContain('Read');
    expect(first.tools).not.toContain('ReadMediaFile');

    mergedFlag = false;
    mergedFlagChanges.fire();
    model.script(call('Read', { path: pngPath }), say('image read'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'read image' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    const second = model.requests('main')[1]!;
    expect(second.view.tools).toEqual(first.view.tools);
    expect(second.remindersSinceReply.join('\n')).toContain('"read_media_merged" is now disabled');
    expect(second.remindersSinceReply.join('\n')).toContain('/new');
    expect(second.rawBody).not.toContain('has an updated description');
    expect(agent.get(IAgentLoopService).isReadMediaMerged()).toBe(true);
    expect(model.requests('main')[2]!.texts('tool').join('\n')).toContain('Read image file. Mime type: image/png.');
    expect(model.requests('main')[2]!.rawBody).toContain('"type":"image_url"');
  } finally {
    mergedFlag = false;
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('keeps settled split tools on cold resume with read_media_merged ON and reminds once', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  model.script(say('before resume'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'start session' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const initial = model.requests('main')[0]!;
  expect(initial.tools).toContain('ReadMediaFile');

  const persistence = new InMemoryWireRecordPersistence(await agent.persistedWireRecords());
  const resumed = createTestAgent(
    wireRecordPersistenceServices(persistence),
    appService(IFlagService, stubFlag((id) => id === READ_MEDIA_MERGED_FLAG_ID)),
    { model },
  );
  try {
    resumed.configure({ modelCapabilities: visionCapabilities });
    await resumed.restorePersisted();
    model.script(say('after resume'), say('second resume turn'));
    await resumed.rpc.prompt({ input: [{ type: 'text', text: 'continue session' }] });
    expect(await resumed.untilTurnEnd()).toContainEqual(completed);

    const resumedRequest = model.requests('main')[1]!;
    expect(resumedRequest.view.tools).toEqual(initial.view.tools);
    expect(resumedRequest.remindersSinceReply.join('\n')).toContain('"read_media_merged" is now enabled');
    expect(resumedRequest.remindersSinceReply.join('\n')).toContain('/new');
    expect(resumedRequest.rawBody).not.toContain('has an updated description');
    expect(resumedRequest.rawBody).not.toContain('has an update, but the update is not applied');

    await resumed.rpc.prompt({ input: [{ type: 'text', text: 'continue again' }] });
    expect(await resumed.untilTurnEnd()).toContainEqual(completed);
    expect(model.requests('main')[2]!.remindersSinceReply.join('\n')).not.toContain('read_media_merged');
  } finally {
    await resumed.dispose();
  }
});

mergedTest('restores settled merged tools verbatim on cold resume without reminders when the flag stays ON', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  model.script(say('merged session'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'start session' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const initial = model.requests('main')[0]!;
  expect(initial.tools).not.toContain('ReadMediaFile');
  const records = await agent.persistedWireRecords();

  const resumed = createTestAgent(
    wireRecordPersistenceServices(new InMemoryWireRecordPersistence(records)),
    appService(IFlagService, stubFlag((id) => id === READ_MEDIA_MERGED_FLAG_ID)),
    { model },
  );
  try {
    resumed.configure({ modelCapabilities: visionCapabilities });
    await resumed.restorePersisted();
    model.script(say('resumed with ON'));
    await resumed.rpc.prompt({ input: [{ type: 'text', text: 'continue ON' }] });
    expect(await resumed.untilTurnEnd()).toContainEqual(completed);
    const onRequest = model.requests('main')[1]!;
    expect(onRequest.view.tools).toEqual(initial.view.tools);
    expect(onRequest.remindersSinceReply).toEqual([]);
  } finally {
    await resumed.dispose();
  }
});

mergedTest('keeps settled merged tools on cold resume with the flag OFF and reminds once', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  model.script(say('merged session'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'start session' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const initial = model.requests('main')[0]!;
  expect(initial.tools).not.toContain('ReadMediaFile');
  const records = await agent.persistedWireRecords();

  const resumed = createTestAgent(
    wireRecordPersistenceServices(new InMemoryWireRecordPersistence(records)),
    appService(IFlagService, stubFlag(() => false)),
    { model },
  );
  try {
    resumed.configure({ modelCapabilities: visionCapabilities });
    await resumed.restorePersisted();
    model.script(say('resumed with OFF'));
    await resumed.rpc.prompt({ input: [{ type: 'text', text: 'continue OFF' }] });
    expect(await resumed.untilTurnEnd()).toContainEqual(completed);
    const offRequest = model.requests('main')[1]!;
    expect(offRequest.view.tools).toEqual(initial.view.tools);
    expect(offRequest.remindersSinceReply.join('\n')).toContain('"read_media_merged" is now disabled');
    expect(offRequest.remindersSinceReply.join('\n')).toContain('/new');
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
