import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { call, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { Emitter } from '#/_base/event';
import { IFlagService } from '#/app/flag/flag';
import { IAgentLoopService } from '#/agent/loop/loop';
import { READ_MEDIA_MERGED_FLAG_ID } from '#/agent/media/flag';
import { IAgentReadMediaModeService } from '#/agent/media/readMediaMode';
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

const completed = expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) });

const visionCapabilities = {
  image_in: true,
  video_in: true,
  tool_use: true,
  thinking: false,
  maxContextSize: 1_000_000,
};

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

function flagChangeReminder(state: 'enabled' | 'disabled'): unknown {
  return expect.stringContaining(
    `Experimental feature "read_media_merged" is now ${state}. ` +
      'This session keeps the tools it started with; start a new session (/new) to apply the change',
  );
}

const mergedTest = base.extend<TestkitAgentFixtures>(
  testkitAgentFixtures(appService(IFlagService, stubFlag((id) => id === READ_MEDIA_MERGED_FLAG_ID))),
);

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
  expect(agent.get(IAgentReadMediaModeService).merged()).toBe(true);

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

mergedTest('keeps ReadMediaFile and a stable tool baseline when Read is disabled by tool policy', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  agent.get(IAgentLoopService).update({ disallowedTools: ['Read'] });
  model.script(say('ready'), say('still split'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const request = model.requests('main')[0]!;
  expect(request.tools).toContain('ReadMediaFile');
  expect(request.tools).not.toContain('Read');
  expect(request.remindersSinceReply).toEqual([]);

  await agent.rpc.prompt({ input: [{ type: 'text', text: 'next' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);
  expect(model.requests('main')[1]!.view.tools).toEqual(request.view.tools);
  expect(model.requests('main')[1]!.remindersSinceReply).toEqual([]);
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
    .toContain('an image, or a video file');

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

flippingTest('keeps frozen split tools executable on an OFF to ON flip while reminding once', async ({ agent, model }) => {
  mergedFlag = false;
  agent.configure({ modelCapabilities: visionCapabilities });
  const tempDir = mkdtempSync(join(tmpdir(), 'read-media-merged-'));
  try {
    const pngPath = join(tempDir, 'sample.png');
    writeFileSync(pngPath, PNG_BYTES);

    model.script(say('first turn'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    const first = model.requests('main')[0]!;
    expect(first.tools).toContain('ReadMediaFile');
    expect(first.view.tools.find((tool) => tool.name === 'Read')?.description)
      .toContain('Read a UTF-8 or UTF-16 text file');

    mergedFlag = true;
    mergedFlagChanges.fire();
    model.script(call('ReadMediaFile', { path: pngPath }), say('image read'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'read image' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    const second = model.requests('main')[1]!;
    expect(second.view.tools).toEqual(first.view.tools);
    expect(second.remindersSinceReply).toEqual([flagChangeReminder('enabled')]);
    expect(agent.get(IAgentReadMediaModeService).merged()).toBe(false);
    expect(model.requests('main')[2]!.texts('tool').join('\n')).toContain('Read image file. Mime type: image/png.');
    expect(model.requests('main')[2]!.rawBody).toContain('"type":"image_url"');

    model.script(say('no repeated reminder'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'again' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    expect(model.requests('main')[3]!.remindersSinceReply).toEqual([]);

    mergedFlag = false;
    mergedFlagChanges.fire();
    model.script(say('back to baseline'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'off again' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    const fourth = model.requests('main')[4]!;
    expect(fourth.view.tools).toEqual(first.view.tools);
    expect(fourth.remindersSinceReply).toEqual([]);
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
    expect(second.remindersSinceReply).toEqual([flagChangeReminder('disabled')]);
    expect(agent.get(IAgentReadMediaModeService).merged()).toBe(true);
    expect(model.requests('main')[2]!.texts('tool').join('\n')).toContain('Read image file. Mime type: image/png.');
    expect(model.requests('main')[2]!.rawBody).toContain('"type":"image_url"');
  } finally {
    mergedFlag = false;
    rmSync(tempDir, { recursive: true, force: true });
  }
});

flippingTest.for([
  { created: false, resumed: true, reminder: 'enabled' },
  { created: true, resumed: true, reminder: undefined },
  { created: true, resumed: false, reminder: 'disabled' },
] as const)(
  'keeps settled tools on cold resume (created merged: $created, resumed merged: $resumed)',
  async ({ created, resumed, reminder }, { agent, model }) => {
    mergedFlag = created;
    agent.configure({ modelCapabilities: visionCapabilities });
    model.script(say('before resume'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'start session' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    const initial = model.requests('main')[0]!;
    expect(initial.tools.includes('ReadMediaFile')).toBe(!created);

    const resumedAgent = createTestAgent(
      wireRecordPersistenceServices(new InMemoryWireRecordPersistence(await agent.persistedWireRecords())),
      appService(IFlagService, stubFlag((id) => id === READ_MEDIA_MERGED_FLAG_ID && resumed)),
      { model },
    );
    try {
      resumedAgent.configure({ modelCapabilities: visionCapabilities });
      await resumedAgent.restorePersisted();
      model.script(say('after resume'), say('second resume turn'));
      await resumedAgent.rpc.prompt({ input: [{ type: 'text', text: 'continue session' }] });
      expect(await resumedAgent.untilTurnEnd()).toContainEqual(completed);

      const resumedRequest = model.requests('main')[1]!;
      expect(resumedRequest.view.tools).toEqual(initial.view.tools);
      expect(resumedRequest.remindersSinceReply).toEqual(reminder === undefined ? [] : [flagChangeReminder(reminder)]);

      await resumedAgent.rpc.prompt({ input: [{ type: 'text', text: 'continue again' }] });
      expect(await resumedAgent.untilTurnEnd()).toContainEqual(completed);
      expect(model.requests('main')[2]!.remindersSinceReply).toEqual([]);
    } finally {
      mergedFlag = false;
      await resumedAgent.dispose();
    }
  },
);

mergedTest('reads images with merged Read after a cold resume', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  const tempDir = mkdtempSync(join(tmpdir(), 'read-media-merged-'));
  const pngPath = join(tempDir, 'sample.png');
  writeFileSync(pngPath, PNG_BYTES);
  model.script(say('before resume'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'start session' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const resumedAgent = createTestAgent(
    wireRecordPersistenceServices(new InMemoryWireRecordPersistence(await agent.persistedWireRecords())),
    permissionModeServices('yolo'),
    appService(IFlagService, stubFlag()),
    { model },
  );
  try {
    resumedAgent.configure({ modelCapabilities: visionCapabilities });
    await resumedAgent.restorePersisted();
    model.script(call('Read', { path: pngPath }), say('image read'));
    await resumedAgent.rpc.prompt({ input: [{ type: 'text', text: 'read image' }] });
    expect(await resumedAgent.untilTurnEnd()).toContainEqual(completed);

    expect(model.requests('main')[1]!.tools).not.toContain('ReadMediaFile');
    expect(model.requests('main')[2]!.texts('tool').join('\n')).toContain('Read image file. Mime type: image/png.');
    expect(model.requests('main')[2]!.rawBody).toContain('"type":"image_url"');
  } finally {
    await resumedAgent.dispose();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

const yoloMergedTest = base.extend<TestkitAgentFixtures>(
  testkitAgentFixtures(
    permissionModeServices('yolo'),
    appService(IFlagService, stubFlag((id) => id === READ_MEDIA_MERGED_FLAG_ID)),
  ),
);

yoloMergedTest('stops reading media with merged Read once ReadMediaFile is disabled mid-session', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  const tempDir = mkdtempSync(join(tmpdir(), 'read-media-merged-'));
  const pngPath = join(tempDir, 'sample.png');
  writeFileSync(pngPath, PNG_BYTES);
  try {
    model.script(say('merged'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'hi' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    const first = model.requests('main')[0]!;
    expect(first.tools).not.toContain('ReadMediaFile');

    agent.get(IAgentLoopService).update({ disallowedTools: ['ReadMediaFile'] });
    model.script(call('Read', { path: pngPath }), say('refused'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'read image' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);

    expect(model.requests('main')[1]!.view.tools).toEqual(first.view.tools);
    const toolText = model.requests('main')[2]!.texts('tool').join('\n');
    expect(toolText).toContain('is an image file. Only text files can be read.');
    expect(model.requests('main')[2]!.rawBody).not.toContain('"type":"image_url"');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});
