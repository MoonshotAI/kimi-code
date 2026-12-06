import { describe, expect, it } from 'bun:test';

import { stripMediaParts } from '#/agent/media/mediaRef';

describe('stripMediaParts', () => {
  it('drops media parts and keeps the rest of the message', () => {
    const messages = [
      {
        role: 'user' as const,
        content: [
          { type: 'text' as const, text: 'hi' },
          { type: 'image_url' as const, imageUrl: { url: 'kimi-file://file_1' } },
        ],
      },
    ];

    const out = stripMediaParts(messages);

    expect(out[0]?.content).toHaveLength(1);
    expect(out[0]?.content[0]).toMatchObject({ type: 'text' });
  });

  it('keeps the message object when it carries no media', () => {
    const messages = [
      { role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] },
    ];

    expect(stripMediaParts(messages)[0]).toBe(messages[0]);
  });
});
