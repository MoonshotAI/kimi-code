import { ONE_PIXEL_PNG_BASE64, dataUrl } from '@moonshot-ai/testkit/fixtures';
import { call, say } from '@moonshot-ai/testkit/model';
import { modelFixtures, type ModelFixtures } from '@moonshot-ai/testkit/vitest';
import { expect, test as base } from 'vitest';

import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { InMemoryStorageService } from '#/persistence/backends/memory/inMemoryStorageService';
import {
  InMemoryWireRecordPersistence,
  createTestAgent,
  permissionModeServices,
  wireRecordPersistenceServices,
} from '../../harness';
import { shapeTool } from '../../harness/toolResultShapes';

const completed = expect.objectContaining({ event: 'turn.ended', args: expect.objectContaining({ reason: 'completed' }) });

const visionCapabilities = {
  image_in: true,
  video_in: false,
  tool_use: true,
  thinking: false,
  maxContextSize: 1_000_000,
};

const inlineOnlyProvider = {
  type: 'openai',
  apiKey: 'test-key',
  baseUrl: 'https://api.example.test/v1',
  model: 'vision-model',
} as const;

const PNG_BYTES = Buffer.concat([Buffer.from(ONE_PIXEL_PNG_BASE64, 'base64'), Buffer.alloc(4096, 7)]);
const PNG_DATA_URL = dataUrl('image/png', PNG_BYTES);

const test = base.extend<ModelFixtures>(modelFixtures());

test('hydrates restored tool-result blobref history across cold-resume follow-up turns instead of sending blobref:', async ({ model }) => {
  const storage = new InMemoryStorageService();
  const live = createTestAgent(permissionModeServices('yolo'), { storage, model });
  live.configure({ provider: inlineOnlyProvider, modelCapabilities: visionCapabilities });
  live.get(IAgentToolRegistryService).register(shapeTool('ProbeMedia', {
    image: {
      output: [
        { type: 'text', text: 'here is the picture' },
        { type: 'image_url', imageUrl: { url: PNG_DATA_URL } },
      ],
    },
  }));
  try {
    model.script(call('ProbeMedia', { shape: 'image' }), say('image read'));
    await live.rpc.prompt({ input: [{ type: 'text', text: 'probe the image' }] });
    expect(await live.untilTurnEnd()).toContainEqual(completed);
    expect(model.requests('main')[1]!.rawBody).toContain(PNG_DATA_URL);

    const records = await live.persistedWireRecords();
    expect(JSON.stringify(records)).toContain('blobref:image/png;');

    const resumed = createTestAgent(
      wireRecordPersistenceServices(new InMemoryWireRecordPersistence(records)),
      permissionModeServices('yolo'),
      { storage, model },
    );
    try {
      resumed.configure({ provider: inlineOnlyProvider, modelCapabilities: visionCapabilities });
      await resumed.restorePersisted();
      model.script(say('inline after resume'), say('inline on follow-up'));
      await resumed.rpc.prompt({ input: [{ type: 'text', text: 'describe it again' }] });
      expect(await resumed.untilTurnEnd()).toContainEqual(completed);

      const afterResume = model.requests('main')[2]!;
      expect(afterResume.rawBody).not.toContain('blobref:');
      expect(afterResume.rawBody).toContain(PNG_DATA_URL);

      await resumed.rpc.prompt({ input: [{ type: 'text', text: 'and once more?' }] });
      expect(await resumed.untilTurnEnd()).toContainEqual(completed);

      const followUp = model.requests('main')[3]!;
      expect(followUp.rawBody).not.toContain('blobref:');
      expect(followUp.rawBody).toContain(PNG_DATA_URL);
    } finally {
      await resumed.dispose();
    }
  } finally {
    await live.dispose();
  }
});
