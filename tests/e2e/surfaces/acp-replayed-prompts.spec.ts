import { expect, test } from '@playwright/test';

import { userTextsOf } from './acp';

test('keeps adjacent replayed prompts distinct when compaction removed the reply between them', () => {
  const prompts = userTextsOf([
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Plan the trip.' } },
    { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Book the ferry.' } },
  ]);
  expect(prompts).not.toContain('Plan the trip.Book the ferry.');
  expect(prompts).toEqual(['Plan the trip.', 'Book the ferry.']);
});
