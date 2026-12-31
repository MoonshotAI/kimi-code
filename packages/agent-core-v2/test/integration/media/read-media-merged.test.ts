import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ToolDescription } from '@moonshot-ai/core/llm/message';
import { call, say } from '@moonshot-ai/testkit/model';
import { expect, test as base } from 'vitest';

import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentReadMediaModeService } from '#/features/media/readMediaMode';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import type { WireRecord } from '#/wire/record';
import {
  InMemoryWireRecordPersistence,
  createTestAgent,
  permissionModeServices,
  testkitAgentFixtures,
  wireRecordPersistenceServices,
  type TestkitAgentFixtures,
} from '../../harness';

const completed = expect.objectContaining({
  type: '[rpc]',
  event: 'agent.loop.event',
  args: expect.objectContaining({ event: expect.objectContaining({ type: 'turn.ended', outcome: expect.objectContaining({ type: 'done' }) }) }),
});

const visionCapabilities = {
  image_in: true,
  video_in: true,
  tool_use: true,
  thinking: false,
  maxContextSize: 1_000_000,
};

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

const LEGACY_READ_MEDIA_TOOL: ToolDescription = {
  name: 'ReadMediaFile',
  description: 'Read media content from a file.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' } },
    required: ['path'],
    additionalProperties: false,
  },
};

function withLegacySplitTools(records: WireRecord[]): WireRecord[] {
  return records.map((record) => {
    if (record.type !== 'tools.settled') return record;
    const settled = record as WireRecord & { tools: readonly ToolDescription[] };
    return { ...settled, tools: [...settled.tools, LEGACY_READ_MEDIA_TOOL] };
  });
}

const mergedTest = base.extend<TestkitAgentFixtures>(testkitAgentFixtures());

mergedTest('starts a new session with merged Read and without ReadMediaFile in wire tools', async ({ agent, model }) => {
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
  expect(request.remindersSinceReply).toEqual([]);

  agent.get(IAgentLoopService).update({ disallowedTools: [] });
  expect(agent.get(IAgentReadMediaModeService).merged()).toBe(false);
  expect(agent.get(IAgentReadMediaModeService).registersMediaTool()).toBe(true);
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

mergedTest('keeps merged Read tools on cold resume', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  model.script(say('before resume'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'start session' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);
  const initial = model.requests('main')[0]!;
  expect(initial.tools).not.toContain('ReadMediaFile');

  const resumedAgent = createTestAgent(
    wireRecordPersistenceServices(new InMemoryWireRecordPersistence(await agent.persistedWireRecords())),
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
    expect(resumedRequest.remindersSinceReply).toEqual([]);

    await resumedAgent.rpc.prompt({ input: [{ type: 'text', text: 'continue again' }] });
    expect(await resumedAgent.untilTurnEnd()).toContainEqual(completed);
    expect(model.requests('main')[2]!.view.tools).toEqual(initial.view.tools);
  } finally {
    await resumedAgent.dispose();
  }
});

mergedTest.for(['current', 'legacy', 'reworded'] as const)('reads images after restoring the %s merged Read schema', async (schema, { agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  const tempDir = mkdtempSync(join(tmpdir(), 'read-media-merged-'));
  const pngPath = join(tempDir, 'sample.png');
  writeFileSync(pngPath, PNG_BYTES);
  model.script(say('before resume'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'start session' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const records = structuredClone(await agent.persistedWireRecords());
  if (schema !== 'current') {
    const settled = records.find((record) => record.type === 'tools.settled') as WireRecord & { tools: ToolDescription[] };
    const parameters = settled.tools.find((tool) => tool.name === 'Read')!.parameters;
    const properties = parameters['properties'] as Record<string, { description: string }>;
    if (schema === 'legacy') {
      delete parameters['title'];
      properties['path']!.description = 'Path to a text, image, or video file, or a kimi-file:// attachment reference in the current session. Relative filesystem paths resolve against the working directory; a path outside the working directory must be absolute. Directories are not supported; use `ls` via Bash for a known directory, or Glob for pattern search.';
      properties['line_offset']!.description = 'The line number to start reading from. Omit to start at line 1. Negative values read from the end of the file (for example, -100 reads the last 100 lines).';
      properties['n_lines']!.description = 'The number of lines to read. Omit to read toward the end of the file. Results are bounded by max_chars, with continuation arguments when the requested range is incomplete.';
    } else {
      properties['path']!.description = 'The file to open.';
    }
    model.expectCacheBreak('the resumed session used different Read parameter descriptions');
  }

  const resumedAgent = createTestAgent(
    wireRecordPersistenceServices(new InMemoryWireRecordPersistence(records)),
    permissionModeServices('yolo'),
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
    expect(resumedAgent.get(IAgentToolRegistryService).resolve('ReadMediaFile')).toBeUndefined();
  } finally {
    await resumedAgent.dispose();
    rmSync(tempDir, { recursive: true, force: true });
  }
});

mergedTest('keeps ReadMediaFile executable when resuming a session created before Read merged media', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: visionCapabilities });
  const tempDir = mkdtempSync(join(tmpdir(), 'read-media-legacy-'));
  const pngPath = join(tempDir, 'sample.png');
  writeFileSync(pngPath, PNG_BYTES);
  try {
    model.script(say('before upgrade'));
    await agent.rpc.prompt({ input: [{ type: 'text', text: 'start session' }] });
    expect(await agent.untilTurnEnd()).toContainEqual(completed);
    const legacyRecords = withLegacySplitTools(await agent.persistedWireRecords());

    const resumedAgent = createTestAgent(
      wireRecordPersistenceServices(new InMemoryWireRecordPersistence(legacyRecords)),
      permissionModeServices('yolo'),
      { model },
    );
    try {
      resumedAgent.configure({ modelCapabilities: visionCapabilities });
      await resumedAgent.restorePersisted();
      model.expectCacheBreak('the resumed session was recorded before Read merged media');
      model.script(
        call('Read', { path: pngPath }, { id: 'call_read' }),
        call('ReadMediaFile', { path: pngPath }, { id: 'call_media' }),
        say('image read'),
      );
      await resumedAgent.rpc.prompt({ input: [{ type: 'text', text: 'read image' }] });
      expect(await resumedAgent.untilTurnEnd()).toContainEqual(completed);

      expect(resumedAgent.get(IAgentReadMediaModeService).merged()).toBe(false);
      expect(model.requests('main')[1]!.tools).toContain('ReadMediaFile');
      const toolText = model.requests('main')[3]!.texts('tool').join('\n');
      expect(toolText).toContain('use ReadMediaFile for image and video files');
      expect(toolText).toContain('Read image file. Mime type: image/png.');
      expect(model.requests('main')[3]!.rawBody).toContain('"type":"image_url"');
    } finally {
      await resumedAgent.dispose();
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

const yoloMergedTest = base.extend<TestkitAgentFixtures>(
  testkitAgentFixtures(permissionModeServices('yolo')),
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
    expect(agent.get(IAgentToolRegistryService).resolve('ReadMediaFile')).toBeUndefined();
    const toolText = model.requests('main')[2]!.texts('tool').join('\n');
    expect(toolText).toContain('is an image file. Only text files can be read.');
    expect(model.requests('main')[2]!.rawBody).not.toContain('"type":"image_url"');
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});
