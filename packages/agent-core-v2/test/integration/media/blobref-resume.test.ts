import { say } from '@moonshot-ai/testkit/model';
import { homeFixtures, type HomeFixtures, modelFixtures, verifyModelOnce } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { dehydrateLoopJournalRecord } from '#/wire/dehydrate';
import { IWireService } from '#/wire/wire';
import type { WireRecord } from '#/wire/record';
import {
  InMemoryWireRecordPersistence,
  homeDirServices,
  openTestAgent,
  permissionModeServices,
  type TestkitAgentFixtures,
} from '../../harness';

const completed = expect.objectContaining({
  type: '[rpc]',
  event: 'core.loop.event',
  args: expect.objectContaining({ committed: expect.objectContaining({ reason: 'completed' }) }),
});

const capabilities = {
  image_in: true,
  video_in: true,
  audio_in: true,
  tool_use: true,
  thinking: false,
  maxContextSize: 1_000_000,
};

const resumeTest = base.extend<TestkitAgentFixtures & HomeFixtures>({
  ...homeFixtures(),
  ...modelFixtures(),
  agent: async ({ model, testHome }, use) => {
    const persistence = new InMemoryWireRecordPersistence();
    const agent = await openTestAgent(homeDirServices(testHome.dataDir), permissionModeServices('yolo'), { model, persistence });
    try {
      await use(agent);
      verifyModelOnce(model);
    } finally {
      await agent.dispose();
    }
  },
});

resumeTest('hydrates spilled inline media with a session path after a cold resume', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: capabilities });
  const pngBytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(4096, 7),
  ]);
  const dataUrl = `data:image/png;base64,${pngBytes.toString('base64')}`;
  const loopEvent = (event: Record<string, unknown>): WireRecord =>
    ({ type: 'context.append_loop_event', agentId: 'main', event }) as unknown as WireRecord;

  const wire = agent.get(IWireService);
  await wire.seal();
  const priorTurn: WireRecord[] = [
    { type: 'turn.prompt', agentId: 'main', turnId: 0, input: [{ type: 'text', text: 'look at this' }] } as unknown as WireRecord,
    { type: 'context.append_message', agentId: 'main', message: { role: 'user', content: [{ type: 'text', text: 'look at this' }] } } as unknown as WireRecord,
    loopEvent({ type: 'step.begin', uuid: 'step-1', turnId: '0', step: 1 }),
    loopEvent({
      type: 'tool.call',
      uuid: 'call-1',
      turnId: '0',
      step: 1,
      stepUuid: 'step-1',
      toolCallId: 'call_1',
      name: 'ReadMediaFile',
      args: { path: 'shot.png' },
      argsRaw: '{"path":"shot.png"}',
    }),
    loopEvent({
      type: 'tool.result',
      uuid: 'result-1',
      turnId: '0',
      step: 1,
      stepUuid: 'step-1',
      toolCallId: 'call_1',
      result: { output: [{ type: 'image_url', imageUrl: { url: dataUrl } }] },
    }),
    loopEvent({ type: 'step.end', uuid: 'step-1', turnId: '0', step: 1, finishReason: 'tool_use' }),
    loopEvent({ type: 'step.begin', uuid: 'step-2', turnId: '0', step: 2 }),
    loopEvent({ type: 'content.part', uuid: 'part-1', turnId: '0', step: 2, stepUuid: 'step-2', block: 0, part: { type: 'text', text: 'seen' } }),
    loopEvent({ type: 'step.end', uuid: 'step-2', turnId: '0', step: 2, finishReason: 'end_turn' }),
    { type: 'turn.ended', agentId: 'main', turnId: 0, reason: 'completed' } as unknown as WireRecord,
  ];
  for (const record of priorTurn) wire.appendRecord(record, dehydrateLoopJournalRecord);
  await wire.flush();

  const persisted = await agent.persistedWireRecords();
  expect(JSON.stringify(persisted)).toContain('blobref:image/png;');

  await agent.restore(persisted);
  model.script(say('continued'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const rawBody = model.requests('main')[0]!.rawBody;
  expect(rawBody).not.toContain('blobref:');
  expect(rawBody).not.toContain('[media missing]');
  expect(rawBody).toMatch(/"url":"(?:data:image\/png;base64,|ms:\/\/)/);
  const parsed = JSON.parse(rawBody) as { messages: { content?: unknown }[] };
  const texts = parsed.messages.flatMap((message) =>
    Array.isArray(message.content)
      ? (message.content as { type: string; text?: string }[]).filter((part) => part.type === 'text').map((part) => part.text ?? '')
      : [],
  );
  expect(texts.join('\n')).toMatch(/<image[^>]*path="[^"]*\/media\/f_[0-9a-f]+\.png">/);
});

resumeTest('keeps the encoded data of an image the user sends out of the session record', async ({ agent, model }) => {
  agent.configure({ modelCapabilities: capabilities });
  const encoded = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(8192, 7),
  ]).toString('base64');
  model.script(say('seen'));

  await agent.rpc.prompt({
    input: [
      { type: 'text', text: 'look at this' },
      { type: 'image_url', imageUrl: { url: `data:image/png;base64,${encoded}` } },
    ],
  });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const withEncodedImage = (await agent.persistedWireRecords())
    .filter((record) => JSON.stringify(record).includes(encoded))
    .map((record) => record.type);
  expect(withEncodedImage).toEqual([]);
});
