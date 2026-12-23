// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shallowRef } from 'vue';
import { createConversationProjector, type ConversationProjector, type TurnBlock } from '../../../src/renderer/core/client';
import type { ConversationTurn, ReasoningItem } from '../../../src/renderer/core/conversation';
import ThinkingBlock from '../../../src/renderer/features/chat/ThinkingBlock.vue';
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

describe('ThinkingBlock live elapsed clock', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(LOCAL_AT);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('shows no 30s jump on the first frame and counts up from 1s when the daemon clock is 30s behind', async () => {
    const projector = createConversationProjector();
    const block = thinkingBlockOf([liveTurn([reasoning('r0', 'Checking the workspace', 'running')])], projector);
    const { host } = mountThinking(block);

    expect(elapsedText(host)).toBeNull();

    await vi.advanceTimersByTimeAsync(1100);
    expect(elapsedText(host)).toBe('1 秒');

    await vi.advanceTimersByTimeAsync(1000);
    expect(elapsedText(host)).toBe('2 秒');
  });

  it('keeps counting across remounts and adjacent streaming merges without resetting', async () => {
    const projector = createConversationProjector();
    const first = thinkingBlockOf([liveTurn([reasoning('r0', 'Step one', 'running')])], projector);
    const initial = mountThinking(first);

    await vi.advanceTimersByTimeAsync(2500);
    expect(elapsedText(initial.host)).toBe('2 秒');
    initial.unmount();

    const merged = thinkingBlockOf([
      liveTurn([
        reasoning('r0', 'Step one continued', 'running'),
        reasoning('r1', 'Step two', 'running', { started_at: '2026-01-01T00:00:02.000Z' }),
      ]),
    ], projector);
    const remounted = mountThinking(merged);

    expect(elapsedText(remounted.host)).toBe('2 秒');
    await vi.advanceTimersByTimeAsync(1000);
    expect(elapsedText(remounted.host)).toBe('3 秒');
  });

  it('switches to the engine durationMs once streaming ends', async () => {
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
    expect(elapsedText(host)).toBe('4 秒');

    state.value = thinkingBlockOf([
      {
        ...liveTurn([reasoning('r0', 'Done thinking', 'ended', { duration_ms: 3600 })]),
        status: 'ended' as const,
        outcome: 'completed' as const,
      },
    ], projector);
    await vi.advanceTimersByTimeAsync(0);
    expect(elapsedText(host)).toBe('· 3 秒');
  });

  it('restarts from zero when a retry replaces the live reasoning item with the same id', async () => {
    const projector = createConversationProjector();
    const first = thinkingBlockOf([liveTurn([reasoning('s1:0', 'First attempt', 'running')])], projector);
    const state = shallowRef<Thinking>(first);
    const { host } = render(ThinkingBlock, () => ({
      text: state.value.thinking,
      streaming: state.value.streaming,
      startedAt: state.value.startedAt,
      durationMs: state.value.durationMs,
    }), { locale: 'zh' });

    await vi.advanceTimersByTimeAsync(20_000);
    expect(elapsedText(host)).toBe('20 秒');

    state.value = thinkingBlockOf([
      liveTurn([reasoning('s1:0', 'Retried attempt', 'running', { started_at: '2026-01-01T00:00:15.000Z' })]),
    ], projector);
    await vi.advanceTimersByTimeAsync(0);
    expect(elapsedText(host)).toBeNull();

    await vi.advanceTimersByTimeAsync(1100);
    expect(elapsedText(host)).toBe('1 秒');
  });
});
