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

  it('omits audio parts by default so existing clients keep the previous union shape', () => {
    expect(
      projectPromptContentParts([
        { type: 'text', text: 'listen' },
        { type: 'audio_url', audioUrl: { url: 'kimi-file://file_11' } },
        { type: 'audio_url', audioUrl: { url: 'data:audio/wav;base64,QUJD' } },
      ]),
    ).toEqual([{ type: 'text', text: 'listen' }]);
  });

  it('projects audio parts as structured audio content when includeAudio is enabled', () => {
    expect(
      projectPromptContentParts(
        [
          { type: 'audio_url', audioUrl: { url: 'kimi-file://file_11' } },
          { type: 'audio_url', audioUrl: { url: 'data:audio/wav;base64,QUJD' } },
          { type: 'audio_url', audioUrl: { url: 'https://example.com/clip.mp3', id: 'clip-1' } },
        ],
        { includeAudio: true },
      ),
    ).toEqual([
      { type: 'audio', source: { kind: 'session_media', file_id: 'file_11' } },
      { type: 'audio', source: { kind: 'base64', media_type: 'audio/wav', data: 'QUJD' } },
      { type: 'audio', source: { kind: 'url', url: 'https://example.com/clip.mp3', id: 'clip-1' } },
    ]);
  });
});
