import type { ContentPart, MediaPart } from '@moonshot-ai/core/llm/message';
import { describe, expect, it } from 'vitest';

import {
  estimateMediaPartTokens,
  estimateMessageTokens,
} from '@moonshot-ai/core/llm/context-usage';

describe('token estimates for media content parts', () => {
  const imagePart: MediaPart = {
    type: 'image_url',
    imageUrl: { url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB' },
  };
  const audioPart: MediaPart = {
    type: 'audio_url',
    audioUrl: { url: 'data:audio/mp3;base64,AAAA' },
  };
  const videoPart: MediaPart = {
    type: 'video_url',
    videoUrl: { url: 'data:video/mp4;base64,AAAA' },
  };

  it('estimates image parts from dimensions or bounded byte fallback', () => {
    expect(estimateMediaPartTokens(imagePart)).toBeGreaterThan(0);
    expect(
      estimateMediaPartTokens({
        type: 'image_url',
        imageUrl: { url: 'ms://img' },
        media: { width: 512, height: 512 },
      }),
    ).toBe(363);
  });

  it('counts audio and video parts as non-zero bounded media', () => {
    expect(estimateMediaPartTokens(audioPart)).toBeGreaterThan(0);
    expect(estimateMediaPartTokens(videoPart)).toBeGreaterThan(0);
  });

  it('keeps large data URLs bounded instead of counting base64 as text', () => {
    const part: ContentPart = {
      type: 'image_url',
      imageUrl: { url: `data:image/png;base64,${'A'.repeat(4_000_000)}` },
    };

    expect(estimateMediaPartTokens(part as MediaPart)).toBeLessThanOrEqual(4096);
  });

  it('includes media when estimating a whole message', () => {
    const textOnly = estimateMessageTokens({
      role: 'user',
      content: [{ type: 'text', text: 'see screenshot' }],
    });
    const estimate = estimateMessageTokens({
      role: 'user',
      content: [{ type: 'text', text: 'see screenshot' }, imagePart],
    });

    expect(estimate).toBe(textOnly + estimateMediaPartTokens(imagePart));
    expect(estimateMediaPartTokens(imagePart)).toBeGreaterThan(0);
  });
});
