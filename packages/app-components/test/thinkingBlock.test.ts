// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shallowRef } from 'vue';
import { createConversationProjector, type ConversationProjector, type TurnBlock } from '@moonshot-ai/app-core/client';
import type { ConversationTurn, ReasoningItem } from '@moonshot-ai/app-core/conversation';
import ThinkingBlock from '../src/chat/ThinkingBlock.vue';
import { cleanup, render } from './helpers/dom';

const DAEMON_AT = '2026-01-01T00:00:00.000Z';
const LOCAL_AT = '2026-01-01T00:00:30.000Z';

type Thinking = Extract<TurnBlock, { kind: 'thinking' }>;

function reasoning(id: string, text: string, status: 'running' | 'ended', extra: Partial<ReasoningItem> = {}): ReasoningItem {
  return {
    type: 'reasoning',
    item_id: id,
    status,
    outcome: status === 'ended' ? 'completed' : undefined,
    created_at: DAEMON_AT,
    started_at: DAEMON_AT,
    text,
    ...extra,
  };
}

function liveTurn(items: ConversationTurn['items']): ConversationTurn {
  return {
    turn_id: 't0',
    ordinal: 0,
    kind: 'agent',
    status: 'running',
    started_at: DAEMON_AT,
    steps: [],
    items: [
      {
        type: 'user_message',
        item_id: 'p0',
        status: 'ended',
        created_at: DAEMON_AT,
        prompt_ids: ['p0'],
        placement: 'opener',
        origin: { kind: 'user' },
        text: 'hello',
        attachments: [],
        skills: [],
      },
      ...items,
    ],
  };
}

function thinkingBlockOf(turns: ConversationTurn[], projector: ConversationProjector): Thinking {
  const projected = projector(turns, { sessionId: 's' });
  const block = projected[1]?.blocks?.at(-1);
  if (block?.kind !== 'thinking') throw new Error('expected a thinking block');
  return block;
}

function mountThinking(block: Thinking) {
  return render(ThinkingBlock, () => ({
    text: block.thinking,
    streaming: block.streaming,
    startedAt: block.startedAt,
    durationMs: block.durationMs,
  }), { locale: 'zh' });
}

function elapsedText(host: HTMLElement): string | null {
  return host.querySelector('.think-time')?.textContent ?? null;
}

describe('ThinkingBlock duration display', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(LOCAL_AT);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('does not tick a live clock while streaming', async () => {
    const projector = createConversationProjector();
    const block = thinkingBlockOf([liveTurn([reasoning('r0', 'Checking the workspace', 'running')])], projector);
    const { host } = mountThinking(block);

    expect(elapsedText(host)).toBeNull();
    await vi.advanceTimersByTimeAsync(5000);
    expect(elapsedText(host)).toBeNull();
  });

  it('does not show duration after streaming ends', async () => {
    const projector = createConversationProjector();
    const live = thinkingBlockOf([liveTurn([reasoning('r0', 'Done thinking', 'running')])], projector);
    const state = shallowRef<Thinking>(live);
    const { host } = render(ThinkingBlock, () => ({
      text: state.value.thinking,
      streaming: state.value.streaming,
      startedAt: state.value.startedAt,
      durationMs: state.value.durationMs,
    }), { locale: 'zh' });

    await vi.advanceTimersByTimeAsync(4200);
    expect(elapsedText(host)).toBeNull();

    state.value = thinkingBlockOf([
      {
        ...liveTurn([reasoning('r0', 'Done thinking', 'ended', { duration_ms: 3600 })]),
        status: 'ended' as const,
        outcome: 'completed' as const,
      },
    ], projector);
    await vi.advanceTimersByTimeAsync(0);
    expect(elapsedText(host)).toBeNull();
  });
});
