// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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

describe('ThinkingBlock scroll fade', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('caps long expanded traces with keyboard-scrollable fade edges and no floating buttons', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    const projector = createConversationProjector();
    const block = thinkingBlockOf([
      {
        ...liveTurn([reasoning('r0', Array.from({ length: 40 }, (_, i) => `step ${i}`).join('\n'), 'ended')]),
        status: 'ended' as const,
        outcome: 'completed' as const,
      },
    ], projector);
    const { host } = mountThinking(block);
    const inner = host.querySelector<HTMLElement>('.think-body-inner')!;
    Object.defineProperty(inner, 'scrollHeight', { value: 900, configurable: true });
    Object.defineProperty(inner, 'clientHeight', { value: 288, configurable: true });
    host.querySelector<HTMLButtonElement>('.think-head')!.click();
    await vi.waitFor(() => {
      expect(inner.classList.contains('scroll-fade-region')).toBe(true);
      expect(inner.dataset.fade).toBe('bottom');
      expect(inner.getAttribute('tabindex')).toBe('0');
    });
    inner.scrollTop = 300;
    inner.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(inner.dataset.fade).toBe('both'));
    inner.scrollTop = 612;
    inner.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => expect(inner.dataset.fade).toBe('top'));
    expect(host.querySelector('.t3-jump-latest, .jump-latest')).toBeNull();
  });

  it('overrides the collapsed overflow hidden in the open scoped selector', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');
    const sfc = read('../src/chat/ThinkingBlock.vue');
    const openBlock = /\.think-body\.open > \.think-body-inner \{([^}]*)\}/.exec(sfc)?.[1] ?? '';
    expect(openBlock).toContain('overflow-y: auto;');
    expect(read('../src/chat/scrollFade.css')).not.toContain('overflow-y:');
  });
});

describe('ThinkingBlock summary title', () => {
  afterEach(() => {
    cleanup();
  });

  it('shows an icon with the streaming label while running and drops the icon for the settled summary row', async () => {
    const projector = createConversationProjector();
    const live = thinkingBlockOf(
      [liveTurn([reasoning('r0', '**Checking fork icons**\nLet me search the codebase first.', 'running')])],
      projector,
    );
    const state = shallowRef<Thinking>(live);
    const { host } = render(ThinkingBlock, () => ({
      text: state.value.thinking,
      streaming: state.value.streaming,
    }), { locale: 'zh' });

    expect(host.querySelector('.think-title')?.textContent).toBe('思考中…');
    expect(host.querySelector('.think-ic')).not.toBeNull();
    expect(host.querySelector('.think')?.classList.contains('no-icon')).toBe(false);

    state.value = thinkingBlockOf(
      [
        {
          ...liveTurn([reasoning('r0', '**Checking fork icons**\nLet me search the codebase first.', 'ended')]),
          status: 'ended' as const,
          outcome: 'completed' as const,
        },
      ],
      projector,
    );
    await Promise.resolve();
    expect(host.querySelector('.think-title')?.textContent).toBe('Checking fork icons');
    expect(host.querySelector('.think-ic')).toBeNull();
    expect(host.querySelector('.think')?.classList.contains('no-icon')).toBe(true);
  });

  it('keeps the leading icon when nested inside a tool run', () => {
    const { host } = render(ThinkingBlock, () => ({
      text: '**Checking fork icons**\nLet me search the codebase first.',
      streaming: false,
      nested: true,
    }), { locale: 'zh' });

    expect(host.querySelector('.think-title')?.textContent).toBe('Checking fork icons');
    expect(host.querySelector('.think-ic')).not.toBeNull();
    expect(host.querySelector('.think')?.classList.contains('no-icon')).toBe(false);
  });

  it('drops whitespace-only reasoning items', () => {
    const projector = createConversationProjector();
    const projected = projector([liveTurn([reasoning('r0', '   \n  ', 'ended')])], { sessionId: 's' });
    const hasThinking = projected
      .flatMap((turn) => turn.blocks ?? [])
      .some((block) => block.kind === 'thinking');
    expect(hasThinking).toBe(false);
  });
});
