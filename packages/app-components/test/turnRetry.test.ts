// @vitest-environment jsdom
import { createApp, h, nextTick, provide, reactive, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@moonshot-ai/app-markdown', async () => {
  const vue = await import('vue');
  return {
    Markdown: vue.defineComponent({
      name: 'Markdown',
      props: ['text'],
      setup: (props) => () => vue.h('div', { class: 'msg' }, String(props.text ?? '')),
    }),
    createHistoryImageCache: () => ({}),
    HistoryImageCacheKey: Symbol('historyImageCache'),
  };
});

vi.mock('@moonshot-ai/app-composer/transcript', async () => {
  const vue = await import('vue');
  return {
    ComposerText: vue.defineComponent({
      name: 'ComposerText',
      props: ['text'],
      setup: (props) => () => vue.h('span', { class: 'u-text' }, String(props.text ?? '')),
    }),
    copyComposerSnapshot: vi.fn(),
    copyTextWithFlavor: vi.fn(),
  };
});

vi.mock('@moonshot-ai/app-client/client', async () => {
  const vue = await import('vue');
  return {
    useKimiWebClient: () => ({
      experimentalFlags: vue.ref({}),
      activeSessionId: vue.ref(null),
      resolveImageUrl: (src: string) => src,
      notify: vi.fn(),
      detachTask: vi.fn(),
      unqueue: vi.fn(),
    }),
    getClientApi: () => ({}),
  };
});

import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { SessionRatingKey, type SessionRatingBinding } from '@moonshot-ai/app-client/contracts';
import type { ChatTurn } from '@moonshot-ai/app-core/client/types';
import ChatPane from '../src/chat/ChatPane.vue';
import { cleanRetryErrorMessage, retryRawReason, retryTooltipText, type ChatTurnRetry } from '../src/chat/retryPresentation';

const userTurn = { id: 'u1', role: 'user', no: 1, text: 'hi', createdAt: '2025-01-01T10:00:00.000Z' } as ChatTurn;
const ratingBinding: SessionRatingBinding = {
  view: () => ({ phase: 'closed' }),
  shown: vi.fn(),
  select: vi.fn(),
  undo: vi.fn(),
};

let app: App | null = null;
let host: HTMLDivElement;
let mountedProps: { turns: ChatTurn[]; sessionId: string; working: boolean; turnRetry: ChatTurnRetry | null } | null =
  null;

function mount(turnRetry: ChatTurnRetry | null, locale: 'zh' | 'en' = 'zh', working = true): void {
  const props = reactive({
    turns: [userTurn],
    sessionId: 's1',
    working,
    turnRetry,
  });
  mountedProps = props;
  app = createApp({
    setup() {
      provide(SessionRatingKey, ratingBinding);
      return () => h(ChatPane, props as never);
    },
  });
  app.use(createKimiI18n({ locale }));
  app.mount(host);
}

function renderedRetry(): { label: string; reason: string } {
  return {
    label: host.querySelector('.sending-placeholder .wi-label')?.textContent ?? '',
    reason: host.querySelector('.sending-placeholder .sending-retry-reason')?.textContent ?? '',
  };
}

async function hoverRetry(): Promise<string> {
  const target = host.querySelector<HTMLElement>('.sending-placeholder .working-indicator')!;
  document.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
  target.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 24, clientY: 18 }));
  await nextTick();
  expect(document.querySelector('.ui-tip__bubble')).toBeNull();
  await vi.advanceTimersByTimeAsync(160);
  await nextTick();
  const bubble = document.querySelector<HTMLElement>('.ui-tip__bubble');
  expect(bubble?.style.getPropertyValue('--tip-lines')).toBe('8');
  return bubble?.textContent ?? '';
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  mountedProps = null;
  host.remove();
  vi.useRealTimers();
});

describe('ChatPane retry indicator', () => {
  it('shows the raw 429 RPM reason on the main line and cleaned detail in the hover tooltip', async () => {
    mount({
      nextAttempt: 2,
      maxAttempts: 10,
      delayMs: 4200,
      statusCode: 429,
      errorName: 'rate_limit',
      errorMessage: 'APIStatusError: 429 - request reached user+model max RPM: 50',
    });
    await nextTick();

    expect(host.querySelector('.sending-placeholder')?.classList.contains('sending-placeholder--retry')).toBe(true);
    expect(renderedRetry()).toEqual({
      label: '正在重试（2/10） · 5s',
      reason: '429 · request reached user+model max RPM: 50',
    });
    expect(await hoverRetry()).toBe('rate_limit · HTTP 429\nrequest reached user+model max RPM: 50\n第 2/10 次尝试 · 5s 后重试');
  });

  it('shows the tooltip countdown in whole seconds and omits the detail line when empty', async () => {
    mount({ nextAttempt: 7, maxAttempts: 10, delayMs: 14950, statusCode: 503, errorName: 'status', errorMessage: '' });
    await nextTick();
    expect(renderedRetry()).toEqual({ label: '正在重试（7/10） · 15s', reason: '503' });
    expect(await hoverRetry()).toBe('status · HTTP 503\n第 7/10 次尝试 · 15s 后重试');

    await vi.advanceTimersByTimeAsync(1000);
    await nextTick();
    expect(document.querySelector('.ui-tip__bubble')?.textContent).toBe('status · HTTP 503\n第 7/10 次尝试 · 14s 后重试');

    app?.unmount();
    mount(
      { nextAttempt: 7, maxAttempts: 10, delayMs: 14950, statusCode: 503, errorName: 'status', errorMessage: 'Service Unavailable' },
      'en',
    );
    await nextTick();
    expect(await hoverRetry()).toBe('status · HTTP 503\nService Unavailable\nAttempt 7/10 · retrying in 15s');
  });

  it('cleans provider, APIStatusError and duplicate HTTP prefixes from 429 slow down JSON', async () => {
    mount({
      nextAttempt: 3,
      maxAttempts: 10,
      delayMs: 2000,
      statusCode: 429,
      errorName: 'rate_limit',
      errorMessage: '[provider.openai] APIStatusError: HTTP 429 {"error":{"message":"slow down","type":"rate_limit_error"}}',
    }, 'en');
    await nextTick();

    expect(renderedRetry()).toEqual({ label: 'Retrying (3/10) · 2s', reason: '429 · slow down' });
    expect(await hoverRetry()).toBe('rate_limit · HTTP 429\nslow down\nAttempt 3/10 · retrying in 2s');
  });

  it('shows the raw status code and message for overloaded errors', async () => {
    mount({
      nextAttempt: 2,
      maxAttempts: 10,
      delayMs: 8000,
      statusCode: 529,
      errorName: 'overloaded',
      errorMessage: '{"error":{"message":"Overloaded: backend anthropic failure","type":"overloaded_error"}}',
    });
    await nextTick();
    expect(renderedRetry()).toEqual({ label: '正在重试（2/10） · 8s', reason: '529 · Overloaded: backend anthropic failure' });
    expect(await hoverRetry()).toBe('overloaded · HTTP 529\nOverloaded: backend anthropic failure\n第 2/10 次尝试 · 8s 后重试');

    app?.unmount();
    mount({ nextAttempt: 2, maxAttempts: 10, delayMs: 4000, statusCode: 503, errorName: 'overloaded' }, 'en');
    await nextTick();
    expect(renderedRetry()).toEqual({ label: 'Retrying (2/10) · 4s', reason: '503' });
    expect(await hoverRetry()).toBe('overloaded · HTTP 503\nAttempt 2/10 · retrying in 4s');

    app?.unmount();
    mount({ nextAttempt: 2, maxAttempts: 10, delayMs: 4000, errorName: 'overloaded' }, 'en');
    await nextTick();
    expect(renderedRetry()).toEqual({ label: 'Retrying (2/10) · 4s', reason: 'overloaded' });
    expect(await hoverRetry()).toBe('overloaded\nAttempt 2/10 · retrying in 4s');
  });

  it('shows only the status code on the main line when a 500 has an empty message', async () => {
    mount({ nextAttempt: 1, maxAttempts: 10, delayMs: 500, statusCode: 500, errorName: 'status', errorMessage: '   ' });
    await nextTick();
    expect(renderedRetry()).toEqual({ label: '正在重试（1/10） · 1s', reason: '500' });
    expect(await hoverRetry()).toBe('status · HTTP 500\n第 1/10 次尝试 · 1s 后重试');
  });

  it('shows raw connection and timeout messages without an HTTP status code', async () => {
    mount({ nextAttempt: 2, maxAttempts: 10, delayMs: 1500, errorName: 'connection', errorMessage: 'fetch failed' });
    await nextTick();
    expect(renderedRetry()).toEqual({ label: '正在重试（2/10） · 2s', reason: 'fetch failed' });
    expect(await hoverRetry()).toBe('connection\nfetch failed\n第 2/10 次尝试 · 2s 后重试');

    app?.unmount();
    mount({ nextAttempt: 3, maxAttempts: 10, delayMs: 4100, errorName: 'TypeError', errorMessage: 'fetch failed' }, 'en');
    await nextTick();
    expect(renderedRetry()).toEqual({ label: 'Retrying (3/10) · 5s', reason: 'fetch failed' });
    expect(await hoverRetry()).toBe('TypeError\nfetch failed\nAttempt 3/10 · retrying in 5s');

    app?.unmount();
    mount({ nextAttempt: 4, maxAttempts: 10, delayMs: 16000, errorName: 'timeout', errorMessage: 'Request timed out.' }, 'en');
    await nextTick();
    expect(renderedRetry()).toEqual({ label: 'Retrying (4/10) · 16s', reason: 'Request timed out.' });
    expect(await hoverRetry()).toBe('timeout\nRequest timed out.\nAttempt 4/10 · retrying in 16s');
  });

  it('keeps the full raw reason in one flex row for narrow-column ellipsis and reveals it on hover', async () => {
    const longMessage =
      'request reached user+model max RPM: 50 (current: 184) for model kimi-k2.5; please retry after the rate limit window resets';
    mount({
      nextAttempt: 2,
      maxAttempts: 10,
      delayMs: 8000,
      statusCode: 429,
      errorName: 'rate_limit',
      errorMessage: `[provider.rate_limit] APIStatusError: 429 - ${longMessage}`,
    });
    await nextTick();

    const row = host.querySelector('.sending-placeholder--retry .working-indicator');
    const reasonEl = host.querySelector<HTMLElement>('.sending-retry-reason')!;
    expect(row?.querySelector('.wi-face')).not.toBeNull();
    expect(row?.querySelector('.wi-label')?.textContent).toBe('正在重试（2/10） · 8s');
    expect(reasonEl.parentElement).toBe(row);
    expect(reasonEl.textContent).toBe(`429 · ${longMessage}`);

    Object.defineProperty(reasonEl, 'clientWidth', { value: 92, configurable: true });
    Object.defineProperty(reasonEl, 'scrollWidth', { value: 680, configurable: true });
    expect(reasonEl.scrollWidth).toBeGreaterThan(reasonEl.clientWidth);
    expect(await hoverRetry()).toBe(`rate_limit · HTTP 429\n${longMessage}\n第 2/10 次尝试 · 8s 后重试`);
  });

  it('shows the immediate retry state when delayMs is zero', async () => {
    mount({ nextAttempt: 2, maxAttempts: 10, delayMs: 0, statusCode: 429, errorName: 'rate_limit', errorMessage: 'slow down' });
    await nextTick();
    expect(renderedRetry()).toEqual({ label: '正在重试（2/10） · 正在重新请求…', reason: '429 · slow down' });

    app?.unmount();
    mount({ nextAttempt: 2, maxAttempts: 10, delayMs: 0, statusCode: 429, errorName: 'rate_limit', errorMessage: 'slow down' }, 'en');
    await nextTick();
    expect(renderedRetry()).toEqual({ label: 'Retrying (2/10) · Sending…', reason: '429 · slow down' });
  });

  it('counts down the retry delay each second without resetting on identical prop updates', async () => {
    const retry: ChatTurnRetry = {
      nextAttempt: 2,
      maxAttempts: 10,
      delayMs: 8000,
      statusCode: 529,
      errorName: 'overloaded',
      errorMessage: 'Overloaded',
    };
    mount(retry);
    await nextTick();
    expect(renderedRetry().label).toBe('正在重试（2/10） · 8s');

    await vi.advanceTimersByTimeAsync(2000);
    await nextTick();
    expect(renderedRetry().label).toBe('正在重试（2/10） · 6s');

    if (mountedProps) mountedProps.turnRetry = { ...retry };
    await nextTick();
    expect(renderedRetry().label).toBe('正在重试（2/10） · 6s');

    await vi.advanceTimersByTimeAsync(6000);
    await nextTick();
    expect(renderedRetry().label).toBe('正在重试（2/10） · 正在重新请求…');

    await vi.advanceTimersByTimeAsync(5000);
    await nextTick();
    expect(renderedRetry().label).toBe('正在重试（2/10） · 正在重新请求…');

    if (mountedProps) mountedProps.turnRetry = { ...retry, nextAttempt: 3, delayMs: 4000 };
    await nextTick();
    expect(renderedRetry().label).toBe('正在重试（3/10） · 4s');
  });

  it('keeps the live-region status stable while the visual countdown ticks', async () => {
    mount({
      nextAttempt: 2,
      maxAttempts: 10,
      delayMs: 8000,
      statusCode: 429,
      errorName: 'rate_limit',
      errorMessage: 'slow down',
    });
    await nextTick();

    const liveRegion = host.querySelector<HTMLElement>('.sending-placeholder .working-indicator')!;
    expect(liveRegion.getAttribute('role')).toBe('status');
    const label = liveRegion.querySelector<HTMLElement>('.wi-label')!;
    expect(label.childNodes[0]?.textContent).toBe('正在重试（2/10）');
    const initialAccessible = `${label.childNodes[0]?.textContent}${liveRegion.querySelector('.sending-retry-reason')?.textContent ?? ''}`;

    for (let step = 0; step < 3; step += 1) {
      await vi.advanceTimersByTimeAsync(1000);
      await nextTick();
      const ticking = label.querySelector<HTMLElement>('span[aria-hidden="true"]');
      expect(ticking?.textContent).toBe(` · ${7 - step}s`);
      const accessible = `${label.childNodes[0]?.textContent}${liveRegion.querySelector('.sending-retry-reason')?.textContent ?? ''}`;
      expect(accessible).toBe(initialAccessible);
      expect(renderedRetry().label).toBe(`正在重试（2/10） · ${7 - step}s`);
    }
  });

  it('does not show the retry reason or tooltip once the turn is no longer working', async () => {
    mount({ nextAttempt: 2, maxAttempts: 10, delayMs: 4000, statusCode: 429, errorName: 'rate_limit' }, 'zh', false);
    await nextTick();
    expect(host.querySelector('.sending-retry-reason')).toBeNull();
    const target = host.querySelector<HTMLElement>('.sending-placeholder .working-indicator')!;
    document.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
    target.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 24, clientY: 18 }));
    await vi.advanceTimersByTimeAsync(200);
    await nextTick();
    expect(document.querySelector('.ui-tip__bubble')).toBeNull();
  });
});

describe('retryRawReason', () => {
  it('formats status code and raw cleaned message without translation', () => {
    const base = { nextAttempt: 2, maxAttempts: 10, delayMs: 1000 };
    expect(retryRawReason({ ...base, statusCode: 429, errorMessage: 'slow down' })).toBe('429 · slow down');
    expect(retryRawReason({ ...base, statusCode: 429, errorMessage: 'APIStatusError: 429' })).toBe('429');
    expect(retryRawReason({ ...base, statusCode: 429, errorMessage: '[provider.rate_limit] 429: slow down' })).toBe('429 · slow down');
    expect(retryRawReason({ ...base, statusCode: 429, errorMessage: 'HTTP 429 APIStatusError: 429 slow down' })).toBe('429 · slow down');
    expect(retryRawReason({ ...base, statusCode: 429, errorMessage: '{"error":{"message":"APIStatusError: 429 - slow down"}}' })).toBe('429 · slow down');
    expect(retryRawReason({ ...base, statusCode: 500, errorMessage: '' })).toBe('500');
    expect(retryRawReason({ ...base, statusCode: 500 })).toBe('500');
  });

  it('uses the cleaned message without a status code and falls back to errorName or error', () => {
    const base = { nextAttempt: 1, maxAttempts: 10 };
    expect(retryRawReason({ ...base, errorName: 'TypeError', errorMessage: 'fetch failed' })).toBe('fetch failed');
    expect(retryRawReason({ ...base, errorName: 'timeout', errorMessage: 'Request timed out.' })).toBe('Request timed out.');
    expect(retryRawReason({ ...base, errorName: ' overloaded ', errorMessage: '  ' })).toBe('overloaded');
    expect(retryRawReason(base)).toBe('error');
  });
});

describe('cleanRetryErrorMessage', () => {
  it('extracts nested or top-level JSON messages and collapses whitespace', () => {
    expect(cleanRetryErrorMessage('  {"error":\n {"message": "line one\n  line two"}}  ', 400)).toBe('line one line two');
    expect(cleanRetryErrorMessage('{"message":"top level"}', 400)).toBe('top level');
  });

  it('keeps malformed JSON or JSON without a message field intact on one line', () => {
    expect(cleanRetryErrorMessage('{not json\nbroken', 500)).toBe('{not json broken');
    expect(cleanRetryErrorMessage('{"error":{"code":500}}', 500)).toBe('{"error":{"code":500}}');
  });

  it('strips wrapper tags, APIStatusError and duplicate status codes without eating other numbers', () => {
    expect(cleanRetryErrorMessage('[provider.anthropic] [retry] APIStatusError: 429: slow down', 429)).toBe('slow down');
    expect(cleanRetryErrorMessage('HTTP 429', 429)).toBe('');
    expect(cleanRetryErrorMessage('4290 tokens in prompt', 429)).toBe('4290 tokens in prompt');
    expect(cleanRetryErrorMessage('', 500)).toBe('');
    expect(cleanRetryErrorMessage(undefined, 500)).toBe('');
  });

  it('preserves bracketed provider diagnostics while stripping internal wrapper tags', () => {
    const base = { nextAttempt: 2, maxAttempts: 10, delayMs: 1000 };
    expect(retryRawReason({ ...base, statusCode: 429, errorMessage: '[rate limited]' })).toBe('429 · [rate limited]');
    expect(retryRawReason({ ...base, errorMessage: '[SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed' })).toBe(
      '[SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed',
    );
    expect(cleanRetryErrorMessage('[provider.rate_limit] [retry] [SSL: CERTIFICATE_VERIFY_FAILED] bad cert')).toBe(
      '[SSL: CERTIFICATE_VERIFY_FAILED] bad cert',
    );
  });

  it('falls back to generic error metadata and sending state without an empty detail line in tooltips', () => {
    const t = (key: string) => (key === 'conversation.retrySending' ? 'Sending…' : key);
    expect(retryTooltipText({ nextAttempt: 1, maxAttempts: 10, delayMs: 0 }, t)).toBe('error\nSending…');
  });
});
