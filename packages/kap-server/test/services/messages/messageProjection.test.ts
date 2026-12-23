import { describe, expect, it } from 'vitest';

import { projectPromptContentParts } from '../../../src/services/messages/messageProjection';

describe('projectPromptContentParts', () => {
  it('preserves media names in prompt projections', () => {
    const part = {
      type: 'image_url' as const,
      imageUrl: { url: 'kimi-file://file_9', id: 'file_9', name: 'photo.png' },
    };

    expect(projectPromptContentParts([part])).toEqual([
      { type: 'image', source: { kind: 'session_media', file_id: 'file_9' }, name: 'photo.png' },
    ]);
  });
});
