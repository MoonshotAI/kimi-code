import { expect, it } from 'vitest';

import { EVENT2_REGISTRY } from '#/app/event/event2';

it('loads the public wire/v1x entry and extracted leaves without registering Event2 classes or DI', async () => {
  expect(EVENT2_REGISTRY.size).toBe(0);
  const v1x = await import('@moonshot-ai/agent-core-v2/wire/v1x');
  await import('#/wire/v1x/messageCodec');
  await import('#/agent/profile/profileReducer');
  await import('#/agent/undo/turnUndo');
  await import('#/persistence/interface/storageErrors');

  expect(typeof v1x.decode1xRecords).toBe('function');
  expect(typeof v1x.decode1xFile).toBe('function');
  expect(EVENT2_REGISTRY.size).toBe(0);
});
