// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp, defineComponent, effectScope, h, nextTick, provide, ref, shallowRef, type App, type EffectScope } from 'vue';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { DaemonNetworkError } from '@moonshot-ai/app-core/api';

import TurnFeedbackActions from '../../src/renderer/components/feedback/TurnFeedbackActions.vue';
import TurnFeedbackPopover from '../../src/renderer/components/feedback/TurnFeedbackPopover.vue';
import { DesktopFeedbackKey, FEEDBACK_DESCRIPTION_LIMIT, useDesktopFeedback, type FeedbackForm, type TurnFeedbackTarget } from '../../src/renderer/composables/useDesktopFeedback';
import { rendererTrackEventSchema } from '../../src/shared/track-events';

const { api, getClientConfig, track } = vi.hoisted(() => ({
  api: {
    createFeedback: vi.fn(),
    updateFeedback: vi.fn(),
    uploadFeedbackSession: vi.fn(),
    uploadFeedbackAttachment: vi.fn(),
  },
  getClientConfig: vi.fn(),
  track: vi.fn(),
}));
vi.mock('../../src/renderer/api', () => ({ getKimiWebApi: () => api }));
vi.mock('../../src/renderer/lib/track', () => ({ track }));
vi.mock('@moonshot-ai/app-client/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/client')>();
  return {
    ...actual,
    getDeviceApi: (deviceId?: string) => ({
      getClientConfig: (name: string) => getClientConfig(deviceId, name),
    }),
  };
});

const target: TurnFeedbackTarget = { sessionId: 'example-session', turnId: 'turn-1', replyId: 'reply-1' };

const multiRowForm: FeedbackForm = {
  version: 1,
  reply_reasons: {
    negative: [
      { id: 'incorrect', label: { en: 'Incorrect or incomplete', zh: '结果不正确或不完整' } },
      { id: 'mismatch', label: { en: 'Claimed without doing', zh: '声明与执行脱节' } },
      { id: 'hallucination', label: { en: 'Hallucination', zh: '幻觉' } },
      { id: 'slow', label: { en: 'Too slow', zh: '响应太慢' } },
      { id: 'other', label: { en: 'Other', zh: '其他' } },
    ],
    positive: [{ id: 'helpful', label: { en: 'Helpful', zh: '有帮助' } }],
  },
};

class NoopResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

let app: App | undefined;
let container: HTMLDivElement;

beforeEach(() => {
  vi.resetAllMocks();
  api.createFeedback.mockImplementation(async () => ({ feedback_id: 42 }));
  api.updateFeedback.mockImplementation(async () => ({ feedback_id: 42 }));
  api.uploadFeedbackSession.mockResolvedValue({ upload_id: 1 });
  getClientConfig.mockResolvedValue(multiRowForm);
  vi.stubGlobal('ResizeObserver', NoopResizeObserver);
  vi.stubGlobal('matchMedia', vi.fn(() => ({
    matches: false,
    media: '(prefers-color-scheme: dark)',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })));
  container = document.createElement('div');
  document.body.append(container);
});

afterEach(() => {
  app?.unmount();
  app = undefined;
  container.remove();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function createFeedbackStub(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    accountEpoch: ref(0),
    clearDeviceAccount: vi.fn(),
    state: vi.fn(() => undefined),
    isPopoverOpen: vi.fn(() => false),
    closePopover: vi.fn(),
    consumePopoverClose: vi.fn(() => ({ reason: 'unmounted' as const })),
    deviceKind: vi.fn(() => 'local' as const),
    peekForm: vi.fn(() => undefined),
    prefetchForm: vi.fn(),
    loadForm: vi.fn(async () => multiRowForm),
    requireLogin: vi.fn(() => true),
    submitGlobal: vi.fn(),
    chooseRating: vi.fn(),
    submitDetails: vi.fn(),
    ...overrides,
  };
}

describe('TurnFeedbackActions and TurnFeedbackPopover', () => {
  it('prefetches the feedback form when hovering or focusing either thumbs-up or thumbs-down', async () => {
    const feedback = createFeedbackStub();
    app = createApp(defineComponent({
      setup() {
        provide(DesktopFeedbackKey, feedback as never);
        return () => h(TurnFeedbackActions, { target });
      },
    }));
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(container);
    await nextTick();

    const up = container.querySelector<HTMLButtonElement>('button[aria-label="Good response"]');
    const down = container.querySelector<HTMLButtonElement>('button[aria-label="Poor response"]');
    expect(up).not.toBeNull();
    expect(down).not.toBeNull();

    up!.dispatchEvent(new Event('pointerenter'));
    up!.dispatchEvent(new Event('focus'));
    down!.dispatchEvent(new Event('pointerenter'));
    down!.dispatchEvent(new Event('focus'));

    expect(feedback.prefetchForm).toHaveBeenCalledTimes(4);
    expect(feedback.prefetchForm).toHaveBeenNthCalledWith(1, target.sessionId);
    expect(feedback.prefetchForm).toHaveBeenNthCalledWith(2, target.sessionId);
    expect(feedback.prefetchForm).toHaveBeenNthCalledWith(3, target.sessionId);
    expect(feedback.prefetchForm).toHaveBeenNthCalledWith(4, target.sessionId);
  });

  it('uses compact standard tooltips without arrows on reply feedback buttons', async () => {
    vi.useFakeTimers();
    try {
      const feedback = createFeedbackStub();
      app = createApp(defineComponent({
        setup() {
          provide(DesktopFeedbackKey, feedback as never);
          return () => h(TurnFeedbackActions, { target });
        },
      }));
      app.use(createKimiI18n({ locale: 'en' }));
      app.mount(container);
      await nextTick();

      const up = container.querySelector<HTMLButtonElement>('button[aria-label="Good response"]');
      const down = container.querySelector<HTMLButtonElement>('button[aria-label="Poor response"]');
      expect(up?.classList.contains('ui-icon-button--xs')).toBe(true);
      expect(down?.classList.contains('ui-icon-button--xs')).toBe(true);

      let clientX = 10;
      for (const [button, expectedText] of [[up!, 'Good response'], [down!, 'Poor response']] as const) {
        clientX += 20;
        button.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX, clientY: 12 }));
        clientX += 20;
        button.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX, clientY: 12 }));
        await vi.advanceTimersByTimeAsync(200);
        await nextTick();

        const bubble = document.body.querySelector<HTMLElement>('.ui-tip__bubble');
        expect(bubble?.textContent).toBe(expectedText);
        expect(bubble?.classList.contains('ui-tip-surface')).toBe(true);
        expect(bubble?.classList.contains('ui-tip__bubble--arrow')).toBe(false);

        button.dispatchEvent(new MouseEvent('mouseleave'));
        await nextTick();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('renders cached reasons immediately without loading state and keeps an open popover stable while revalidating', async () => {
    let resolveRefresh!: (value: FeedbackForm | null) => void;
    const replacementForm: FeedbackForm = {
      version: 1,
      reply_reasons: {
        negative: [{ id: 'other', label: { en: 'Other', zh: '其他' } }],
        positive: [{ id: 'helpful', label: { en: 'Helpful', zh: '有帮助' } }],
      },
    };
    const feedback = createFeedbackStub({
      peekForm: vi.fn(() => multiRowForm),
      loadForm: vi.fn(() => new Promise<FeedbackForm | null>(resolve => { resolveRefresh = resolve; })),
    });
    const anchor = document.createElement('button');
    container.append(anchor);

    app = createApp(defineComponent({
      setup() {
        provide(DesktopFeedbackKey, feedback as never);
        return () => h(TurnFeedbackPopover, { anchor, target, saving: false, updating: false });
      },
    }));
    app.use(createKimiI18n({ locale: 'zh' }));
    app.mount(container);
    await nextTick();

    const group = container.querySelector<HTMLElement>('.feedback-reasons');
    expect(group).not.toBeNull();
    expect(group?.getAttribute('aria-busy')).toBeNull();
    const pills = () => Array.from(group?.querySelectorAll<HTMLButtonElement>('button') ?? []);
    expect(pills()).toHaveLength(multiRowForm.reply_reasons.negative.length);

    const hallucination = pills().find(button => button.textContent === '幻觉');
    expect(hallucination).toBeDefined();
    hallucination!.click();
    await nextTick();
    expect(hallucination!.getAttribute('aria-pressed')).toBe('true');

    resolveRefresh(replacementForm);
    await Promise.resolve();
    await nextTick();

    expect(pills()).toHaveLength(multiRowForm.reply_reasons.negative.length);
    expect(pills().find(button => button.textContent === '幻觉')?.getAttribute('aria-pressed')).toBe('true');
    const submit = container.querySelector<HTMLButtonElement>('.feedback-popover-footer button');
    expect(submit?.disabled).toBe(false);
    submit!.click();
    await nextTick();
    expect(feedback.submitDetails).toHaveBeenCalledWith(target, {
      reasons: ['hallucination'],
      content: '',
      includeSession: false,
    });
  });

  it('lets reasons wrap naturally without a locked scrolling class after a slow load', async () => {
    let resolveForm!: (value: FeedbackForm | null) => void;
    const feedback = createFeedbackStub({
      peekForm: vi.fn(() => undefined),
      loadForm: vi.fn(() => new Promise<FeedbackForm | null>(resolve => { resolveForm = resolve; })),
    });
    const anchor = document.createElement('button');
    container.append(anchor);

    app = createApp(defineComponent({
      setup() {
        provide(DesktopFeedbackKey, feedback as never);
        return () => h(TurnFeedbackPopover, { anchor, target, saving: false, updating: false });
      },
    }));
    app.use(createKimiI18n({ locale: 'zh' }));
    app.mount(container);
    await nextTick();

    const group = container.querySelector<HTMLElement>('.feedback-reasons');
    expect(group?.getAttribute('aria-busy')).toBe('true');
    expect(group?.classList.contains('feedback-reasons-loading-size')).toBe(false);

    resolveForm(multiRowForm);
    await Promise.resolve();
    await nextTick();

    expect(group?.getAttribute('aria-busy')).toBeNull();
    expect(group?.classList.contains('feedback-reasons-loading-size')).toBe(false);
    expect(Array.from(group?.querySelectorAll('button') ?? []).map(el => el.textContent)).toEqual(
      multiRowForm.reply_reasons.negative.map(reason => reason.label.zh),
    );
  });

  it('focuses the textarea when clicking the editor container or counter area', async () => {
    const feedback = createFeedbackStub({
      peekForm: vi.fn(() => multiRowForm),
      loadForm: vi.fn(async () => multiRowForm),
    });
    const anchor = document.createElement('button');
    container.append(anchor);

    app = createApp(defineComponent({
      setup() {
        provide(DesktopFeedbackKey, feedback as never);
        return () => h(TurnFeedbackPopover, { anchor, target, saving: false, updating: false });
      },
    }));
    app.use(createKimiI18n({ locale: 'zh' }));
    app.mount(container);
    await nextTick();

    const popover = container.querySelector<HTMLElement>('.feedback-popover');
    const editorBox = container.querySelector<HTMLElement>('.feedback-editor');
    const count = container.querySelector<HTMLElement>('.feedback-count');
    const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
    expect(popover).not.toBeNull();
    expect(editorBox).not.toBeNull();
    expect(count).not.toBeNull();
    expect(textarea).not.toBeNull();

    expect(document.activeElement).toBe(popover);

    const onContainer = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    editorBox!.dispatchEvent(onContainer);
    expect(onContainer.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(textarea);

    popover!.focus();
    expect(document.activeElement).toBe(popover);
    const onCounter = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    count!.dispatchEvent(onCounter);
    expect(onCounter.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(textarea);

    const onTextarea = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    textarea!.dispatchEvent(onTextarea);
    expect(onTextarea.defaultPrevented).toBe(false);
  });
});

describe('reply_feedback_popover_closed telemetry', () => {
  let feedbackScope: EffectScope | undefined;

  afterEach(() => {
    feedbackScope?.stop();
    feedbackScope = undefined;
  });

  function trackedClosed() {
    const calls = track.mock.calls.filter(([event]) => event === 'reply_feedback_popover_closed');
    for (const [event, properties] of calls) {
      const parsed = rendererTrackEventSchema.safeParse({ event, properties });
      expect(parsed.success, JSON.stringify(properties)).toBe(true);
    }
    return calls.map(([, properties]) => properties as Record<string, unknown>);
  }

  function mountRealFeedback() {
    feedbackScope = effectScope();
    const signedIn = shallowRef(true);
    const accountId = shallowRef<string | undefined>('user-1');
    const devices = shallowRef<Record<string, { status: 'signedIn' | 'signedOut' }>>({});
    const feedback = feedbackScope.run(() => useDesktopFeedback({
      signedIn: () => signedIn.value,
      accountId: () => accountId.value,
      openLogin: vi.fn(),
      sessionDevice: (sessionId) => sessionId.startsWith('ssh-') ? sessionId : undefined,
      deviceAccounts: () => devices.value,
      deviceUserId: async () => 'user-1',
      openDeviceLogin: vi.fn(),
      deviceConnection: () => 'ssh',
    }))!;
    const showActions = shallowRef(true);
    const currentTarget = shallowRef<TurnFeedbackTarget>({ ...target });
    let replySeq = 1;
    app = createApp(defineComponent({
      setup() {
        provide(DesktopFeedbackKey, feedback);
        return () => showActions.value ? h(TurnFeedbackActions, { target: currentTarget.value }) : null;
      },
    }));
    app.use(createKimiI18n({ locale: 'en' }));
    app.mount(container);
    const nextTurn = async (): Promise<void> => {
      replySeq += 1;
      currentTarget.value = { ...target, replyId: `reply-${replySeq}` };
      await nextTick();
    };
    return { feedback, signedIn, accountId, devices, showActions, nextTurn };
  }

  async function clickDown(): Promise<void> {
    container.querySelector<HTMLButtonElement>('button[aria-label="Poor response"]')!.click();
    await nextTick();
  }

  async function waitForReasons(label: string): Promise<HTMLButtonElement> {
    await vi.waitFor(() => {
      const found = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.feedback-reasons button'))
        .find(button => button.textContent === label);
      expect(found).toBeDefined();
    });
    return Array.from(document.body.querySelectorAll<HTMLButtonElement>('.feedback-reasons button'))
      .find(button => button.textContent === label)!;
  }

  async function typeDetail(text: string): Promise<void> {
    const textarea = document.body.querySelector<HTMLTextAreaElement>('.feedback-editor textarea')!;
    textarea.value = text;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
  }

  it('records selected reason count and text flags exactly once when dismissed with a draft, without leaking content', async () => {
    const { feedback } = mountRealFeedback();
    await clickDown();
    const first = await waitForReasons('Incorrect or incomplete');
    const second = await waitForReasons('Too slow');
    first.click();
    second.click();
    await typeDetail('Secret draft /Users/alice/private/token');
    await nextTick();

    document.body.querySelector<HTMLButtonElement>('.feedback-popover-header button[aria-label="Close"]')!.click();
    await nextTick();

    expect(trackedClosed()).toEqual([{
      outcome: 'abandoned',
      close_reason: 'dismissed',
      has_draft: true,
      reason_count: 2,
      has_text: true,
      over_limit: false,
      form_source: 'remote',
      feedback_id: 42,
      session_id: 'example-session',
      turn_id: 'turn-1',
      reply_id: 'reply-1',
      host_kind: 'local',
    }]);
    const serialized = JSON.stringify(track.mock.calls);
    expect(serialized).not.toContain('Secret draft');
    expect(serialized).not.toContain('/Users/alice');
    expect(serialized).not.toContain('Incorrect or incomplete');

    feedback.closePopover();
    app!.unmount();
    app = undefined;
    expect(trackedClosed()).toHaveLength(1);
  });

  it('captures loading form state before the rating request settles and dismisses via Escape and outside click once each', async () => {
    let finishRating!: (value: { feedback_id: number }) => void;
    api.createFeedback.mockImplementationOnce(() => new Promise(resolve => { finishRating = resolve; }));
    getClientConfig.mockImplementationOnce(() => new Promise(() => {}));
    const { nextTurn } = mountRealFeedback();

    await clickDown();
    expect(document.body.querySelector('.feedback-popover')).not.toBeNull();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await nextTick();

    expect(trackedClosed()).toEqual([expect.objectContaining({
      outcome: 'abandoned',
      close_reason: 'dismissed',
      has_draft: false,
      reason_count: 0,
      has_text: false,
      over_limit: false,
      form_source: 'loading',
    })]);
    expect(trackedClosed()[0]).not.toHaveProperty('feedback_id');

    finishRating({ feedback_id: 42 });
    await Promise.resolve();
    await nextTurn();
    await clickDown();
    await vi.waitFor(() => expect(api.createFeedback).toHaveBeenCalledTimes(2));
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(trackedClosed()).toHaveLength(2);
    expect(trackedClosed()[1]).toMatchObject({ close_reason: 'dismissed', feedback_id: 42 });
  });

  it('records over-limit text and builtin fallback reasons when cancelling thumbs-down', async () => {
    getClientConfig.mockRejectedValueOnce(new Error('offline'));
    mountRealFeedback();
    await clickDown();
    await waitForReasons('Lost context');
    await typeDetail('x'.repeat(FEEDBACK_DESCRIPTION_LIMIT + 1));

    container.querySelector<HTMLButtonElement>('button[aria-label="Remove dislike"]')!.click();
    await nextTick();

    expect(trackedClosed()).toEqual([expect.objectContaining({
      outcome: 'abandoned',
      close_reason: 'cancelled_rating',
      has_draft: true,
      reason_count: 0,
      has_text: true,
      over_limit: true,
      form_source: 'builtin',
      feedback_id: 42,
    })]);
  });

  it('records a submitted outcome once when details are saved and the popover closes', async () => {
    mountRealFeedback();
    await clickDown();
    const reason = await waitForReasons('Incorrect or incomplete');
    reason.click();
    const consent = document.body.querySelector<HTMLInputElement>('.feedback-consent input[type="checkbox"]')!;
    consent.click();
    await nextTick();

    document.body.querySelector<HTMLButtonElement>('.feedback-popover-footer button')!.click();
    await vi.waitFor(() => expect(trackedClosed()).toHaveLength(1));

    expect(api.updateFeedback).toHaveBeenCalledWith(42, {
      kind: 'details', reasons: ['incorrect'], content: undefined, upload_session: true,
    }, target.sessionId);
    expect(trackedClosed()[0]).toMatchObject({
      outcome: 'submitted',
      close_reason: 'submitted',
      has_draft: true,
      reason_count: 1,
      has_text: false,
      over_limit: false,
      form_source: 'remote',
      feedback_id: 42,
    });
    await nextTick();
    expect(trackedClosed()).toHaveLength(1);
  });

  it('records an error close when the rating request fails and closes the popover automatically', async () => {
    api.createFeedback.mockRejectedValueOnce(new DaemonNetworkError({
      message: 'POST /feedback failed with token sk-secret',
      cause: new TypeError('fetch failed'),
      method: 'POST',
      path: '/feedback',
      url: 'http://127.0.0.1:1234/api/v1/feedback',
      requestId: 'req',
      phase: 'fetch',
      timeoutMs: 1000,
      status: 503,
    }));
    mountRealFeedback();
    await clickDown();

    await vi.waitFor(() => expect(trackedClosed()).toHaveLength(1));
    expect(trackedClosed()[0]).toMatchObject({ outcome: 'abandoned', close_reason: 'error', has_draft: false });
    expect(document.body.querySelector('.feedback-popover')).toBeNull();
    expect(JSON.stringify(track.mock.calls)).not.toContain('sk-secret');
  });

  it('records one close per popover lifecycle across session switch, overlay open, leaving chat, account switch, and unmount', async () => {
    const { feedback, accountId, showActions, nextTurn } = mountRealFeedback();
    const transitions: Array<[string, () => Promise<void>]> = [
      ['switched_session', async () => { feedback.closePopover(undefined, 'switched_session'); }],
      ['opened_dialog', async () => { feedback.closePopover(undefined, 'opened_dialog'); }],
      ['left_chat', async () => { feedback.closePopover(undefined, 'left_chat'); }],
      ['account_switched', async () => { accountId.value = 'user-2'; }],
      ['unmounted', async () => { showActions.value = false; }],
    ];

    for (const [index, [expected, close]] of transitions.entries()) {
      if (index > 0) await nextTurn();
      await clickDown();
      await waitForReasons('Incorrect or incomplete');
      await close();
      await nextTick();
      expect(trackedClosed()).toHaveLength(index + 1);
      expect(trackedClosed()[index]).toMatchObject({ close_reason: expected, outcome: 'abandoned', feedback_id: 42 });
    }
  });
});
