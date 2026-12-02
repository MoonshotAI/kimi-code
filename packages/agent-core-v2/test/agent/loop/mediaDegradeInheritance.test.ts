import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import { mediaPlaceholderText } from '@moonshot-ai/core/llm/message';

import { IAgentProfileService } from '#/index';

import { createTestAgent, providerHttpError, type TestAgentContext } from '../../harness';

const OLDEST_URL = 'data:image/png;base64,OLDEST';
const MIDDLE_URL = 'data:image/png;base64,MIDDLE';
const NEWEST_URL = 'data:image/png;base64,NEWEST';

const DEGRADED_IMAGE_TEXT = mediaPlaceholderText('image', 'degraded');

type HistoryMessage = TestAgentContext['llmCalls'][number]['history'][number];

function imageUrls(message: HistoryMessage): string[] {
  return message.content.flatMap((part) =>
    part.type === 'image_url' ? [part.imageUrl.url] : [],
  );
}

function textParts(message: HistoryMessage): string[] {
  return message.content.flatMap((part) => (part.type === 'text' ? [part.text] : []));
}

function imagePromptInput(): Array<{
  readonly type: 'image_url';
  readonly imageUrl: { readonly url: string; readonly id: string };
}> {
  return [
    { type: 'image_url', imageUrl: { url: OLDEST_URL, id: 'oldest' } },
    { type: 'image_url', imageUrl: { url: MIDDLE_URL, id: 'middle' } },
    { type: 'image_url', imageUrl: { url: NEWEST_URL, id: 'newest' } },
  ];
}

describe('agent loop media degradation inheritance', () => {
  let ctx: TestAgentContext;

  beforeEach(async () => {
    ctx = createTestAgent();
    await ctx.restorePersisted();
    ctx.configure({
      modelCapabilities: {
        image_in: true,
        video_in: false,
        audio_in: false,
        thinking: false,
        tool_use: true,
        max_context_tokens: 1_000_000,
      },
    });
    ctx.get(IAgentProfileService).update({ activeToolNames: [] });
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  it('starts a later turn on the media-degraded projection the previous turn settled on', async () => {
    ctx.mockNextProviderResponse(providerHttpError(413, 'request_too_large'));
    ctx.mockNextProviderResponse({ parts: [{ type: 'text', text: 'first turn done' }] });

    await ctx.rpc.prompt({ input: imagePromptInput() });
    await ctx.untilTurnEnd();

    const afterFirstTurn = ctx.llmCalls;
    expect(afterFirstTurn).toHaveLength(2);
    const initial = afterFirstTurn[0]!.history[0]!;
    expect(imageUrls(initial)).toEqual([OLDEST_URL, MIDDLE_URL, NEWEST_URL]);

    const settled = afterFirstTurn[1]!.history[0]!;
    expect(imageUrls(settled)).toEqual([MIDDLE_URL, NEWEST_URL]);
    expect(textParts(settled)).toContain(DEGRADED_IMAGE_TEXT);

    ctx.mockNextResponse({ type: 'text', text: 'second turn done' });
    await ctx.rpc.prompt({ input: [{ type: 'text', text: 'next turn' }] });
    await ctx.untilTurnEnd();

    const calls = ctx.llmCalls;
    expect(calls).toHaveLength(3);
    expect(calls[2]!.history[0]).toEqual(settled);
    expect(imageUrls(calls[2]!.history[0]!)).toEqual([MIDDLE_URL, NEWEST_URL]);
    expect(textParts(calls[2]!.history[0]!)).toContain(DEGRADED_IMAGE_TEXT);
  });
});
