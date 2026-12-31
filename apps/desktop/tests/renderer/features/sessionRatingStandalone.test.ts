// @vitest-environment jsdom
import { createApp, h, nextTick, provide, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createKimiI18n } from '../../../src/renderer/i18n';
import { SessionRatingKey } from '../../../src/renderer/client/contracts';
import type { SessionRatingBinding } from '../../../src/renderer/client/contracts';
import type { ChatTurn } from '../../../src/renderer/core/client/types';
import type { AppSessionRatingView } from '../../../src/renderer/core/api';
import ChatPane from '../../../src/renderer/features/chat/ChatPane.vue';
import { getByRole, getByText, msg } from './helpers/dom';

const OPEN_RATING: AppSessionRatingView = { phase: 'open', appearanceId: 'a1', survey: 'session' };

function turn(over: Partial<ChatTurn>): ChatTurn {
  return { id: 't1', role: 'user', no: 1, text: '', ...over } as ChatTurn;
}

const userTurn = turn({ id: 'u1', role: 'user', text: 'hi', createdAt: '2025-01-01T10:00:00.000Z' });
const answeredTurn = turn({
  id: 'a1',
  role: 'assistant',
  no: 2,
  text: 'hello there',
  createdAt: '2025-01-01T10:00:01.000Z',
  endedAt: '2025-01-01T10:00:02.000Z',
});
const failedTurn = turn({
  id: 'a2',
  role: 'assistant',
  no: 2,
  text: '',
  createdAt: '2025-01-01T10:00:01.000Z',
  endedAt: '2025-01-01T10:00:02.000Z',
});

let app: App | null = null;
let host: HTMLDivElement;
const ratingView = ref<AppSessionRatingView>(OPEN_RATING);
const ratingBinding: SessionRatingBinding = {
  view: () => ratingView.value,
  shown: vi.fn(),
  select: vi.fn(),
  undo: vi.fn(),
  openNpsLink: vi.fn(),
  dismissNps: vi.fn(),
};

function mount(turns: ChatTurn[], extra: Record<string, unknown> = {}): void {
  app = createApp({
    setup() {
      provide(SessionRatingKey, ratingBinding);
      return () => h(ChatPane, { turns, sessionId: 's1', ...extra });
    },
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.mount(host);
}

beforeEach(() => {
  vi.clearAllMocks();
  ratingView.value = OPEN_RATING;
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
  vi.useRealTimers();
  app?.unmount();
  app = null;
  host.remove();
});

describe('ChatPane session rating placement', () => {
  it('attaches the rating row to the reply footer when the last turn has output', async () => {
    mount([userTurn, answeredTurn]);
    await nextTick();
    expect(host.querySelector('.a-msg-ft .session-rating')).not.toBeNull();
    expect(host.querySelector('.sr-tailrow')).toBeNull();
  });

  it('renders the rating row standalone only when the failed turn has no footer', async () => {
    mount([userTurn, failedTurn], { turnFailed: true, turnError: { message: 'boom' } });
    await nextTick();
    expect(host.querySelector('.a-msg-ft')).toBeNull();
    expect(host.querySelector('.turn-failed')).not.toBeNull();
    const tailrow = host.querySelector('.sr-tailrow');
    expect(tailrow).not.toBeNull();
    expect(tailrow!.querySelector('.session-rating')).not.toBeNull();
    const failed = host.querySelector('.turn-failed')!;
    expect(failed.compareDocumentPosition(tailrow!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);

    app?.unmount();
    mount([userTurn, turn({ ...failedTurn, daemonTurnId: 2, forkTurnIndex: 2, daemonTurnState: 'failed' })], {
      turnFailed: true,
      turnError: { message: 'boom' },
      forkEnabled: true,
    });
    await nextTick();
    expect(host.querySelectorAll('.session-rating')).toHaveLength(1);
    expect(host.querySelector('.a-msg-ft .session-rating')).not.toBeNull();
    expect(host.querySelector('.sr-tailrow')).toBeNull();
  });

  it('shows the rating after a failed turn that produced no assistant message', async () => {
    mount([userTurn], { turnFailed: true, turnError: { message: 'No response' } });
    await nextTick();
    expect(host.querySelector('.sr-tailrow .sr-question')?.textContent).toBe('How’s Kimi doing in this session?');
    expect(ratingBinding.shown).toHaveBeenCalledWith('s1', 'a1');
  });

  it('keeps the rating in the footer when the failed turn still produced output', async () => {
    mount([userTurn, answeredTurn], { turnFailed: true, turnError: { message: 'boom' } });
    await nextTick();
    expect(host.querySelector('.a-msg-ft .session-rating')).not.toBeNull();
    expect(host.querySelector('.sr-tailrow')).toBeNull();
  });

  it.each([
    { place: 'the reply footer', last: answeredTurn },
    { place: 'its own row', last: failedTurn },
  ])('sends the picked rating and its undo from $place', async ({ last }) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    mount([userTurn, last], { turnFailed: last === failedTurn });
    vi.runAllTimers();
    getByRole(host, 'button', { name: msg('conversation.sessionRatingGood') }).click();
    expect(ratingBinding.select).toHaveBeenCalledExactlyOnceWith('s1', 'a1', 'good');

    app?.unmount();
    ratingView.value = { phase: 'pending', appearanceId: 'a1', survey: 'session', response: 'good' };
    mount([userTurn, last], { turnFailed: last === failedTurn });
    getByText(host, msg('conversation.sessionRatingUndo')).click();
    expect(ratingBinding.undo).toHaveBeenCalledExactlyOnceWith('s1', 'a1');
  });

  it('drops the left separator in the standalone row and removes the row once the rating closes', async () => {
    mount([userTurn, failedTurn], { turnFailed: true });
    await nextTick();
    const row = host.querySelector('.sr-tailrow .session-rating');
    expect(row).not.toBeNull();
    expect(row!.classList.contains('standalone')).toBe(true);
    ratingView.value = { phase: 'closed' };
    await nextTick();
    await nextTick();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(host.querySelector('.sr-tailrow')).toBeNull();
  });

  it('mounts NpsEntryCard below reply actions and forwards link, dismiss, and thanks states', async () => {
    ratingView.value = {
      phase: 'open',
      appearanceId: 'nps-1',
      survey: 'nps',
      activityId: 'nps_2027_q1',
      surveyUrl: 'https://survey.example.com/nps',
      linkText: { zh: '花 3 分钟给 Kimi Code 打个分', en: 'Rate Kimi Code in 3 minutes' },
      subText: { zh: '有机会获得月度会员', en: 'for a chance at a 1-month membership' },
    };
    mount([userTurn, answeredTurn]);
    await nextTick();

    const footer = host.querySelector('.a-msg-ft')!;
    const npsRow = host.querySelector('.nps-tailrow')!;
    expect(footer.compareDocumentPosition(npsRow) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(ratingBinding.shown).toHaveBeenCalledWith('s1', 'nps-1');

    getByText(host, 'Rate Kimi Code in 3 minutes').click();
    expect(ratingBinding.openNpsLink).toHaveBeenCalledExactlyOnceWith('s1', 'nps-1');

    getByRole(host, 'button', { name: msg('conversation.npsSurveyDismiss') }).click();
    expect(ratingBinding.dismissNps).toHaveBeenCalledExactlyOnceWith('s1', 'nps-1');

    ratingView.value = { ...ratingView.value, phase: 'thanks' };
    await nextTick();
    expect(getByRole(npsRow, 'status').textContent).toContain(msg('conversation.npsSurveyThanks'));
  });
});
