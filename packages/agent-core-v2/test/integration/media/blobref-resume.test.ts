import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, test } from 'bun:test';

import { dehydrateLoopJournalRecord } from '#/agent/loop/journal';
import { IWireService } from '#/wire/wire';
import type { WireRecord } from '#/wire/record';
import {
  InMemoryWireRecordPersistence,
  createTestAgent,
  homeDirServices,
  permissionModeServices,
  type TestAgentContext,
} from '../../harness';

interface FakeModel {
  readonly baseUrl: string;
  script(...steps: readonly unknown[]): unknown;
  requests(lane?: string): readonly { readonly rawBody: string }[];
  verify(): void;
  close(): Promise<void>;
}

interface TestkitModelModule {
  startFakeModel(): Promise<FakeModel>;
  say(text: string | readonly string[]): unknown;
}

const testkit = (await import('@moonshot-ai/testkit/model' as string)) as TestkitModelModule;
const { say, startFakeModel } = testkit;

const completed = expect.objectContaining({
  event: 'turn.ended',
  args: expect.objectContaining({ reason: 'completed' }),
});

const capabilities = {
  image_in: true,
  video_in: true,
  audio_in: true,
  thinking: false,
  tool_use: true,
  max_context_tokens: 1_000_000,
};

const TESTKIT_PROVIDER = {
  type: 'openai',
  apiKey: 'test-key',
  model: 'testkit-model',
} as const;

let homeDir: string;
const agents: TestAgentContext[] = [];
const models: FakeModel[] = [];

beforeEach(() => {
  homeDir = mkdtempSync(join(tmpdir(), 'blobref-resume-'));
});

afterEach(async () => {
  for (const agent of agents.splice(0)) await agent.dispose();
  for (const model of models.splice(0)) await model.close();
  rmSync(homeDir, { recursive: true, force: true });
});

test('keeps spilled inline media in the request after a cold resume', async () => {
  const model = await startFakeModel();
  models.push(model);
  const persistence = new InMemoryWireRecordPersistence();
  const agent = createTestAgent(homeDirServices(homeDir), permissionModeServices('yolo'), {
    model: { baseUrl: model.baseUrl, apiKey: TESTKIT_PROVIDER.apiKey, model: TESTKIT_PROVIDER.model },
    persistence,
  });
  agents.push(agent);
  agent.configure({
    provider: { ...TESTKIT_PROVIDER, baseUrl: model.baseUrl },
    modelCapabilities: capabilities,
  });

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

  await agent.restorePersisted();
  model.script(say('continued'));
  await agent.rpc.prompt({ input: [{ type: 'text', text: 'continue' }] });
  expect(await agent.untilTurnEnd()).toContainEqual(completed);

  const rawBody = model.requests('main')[0]!.rawBody;
  expect(rawBody).not.toContain('blobref:');
  expect(rawBody).not.toContain('[media missing]');
  expect(rawBody).toMatch(/"url":"(?:data:image\/png;base64,|ms:\/\/)/);
  model.verify();
});
