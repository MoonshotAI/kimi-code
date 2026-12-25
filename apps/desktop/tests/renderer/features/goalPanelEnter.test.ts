// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../../src/renderer/i18n';
import { IconResolverKey } from '../../../src/renderer/ui';
import type { AppGoal } from '../../../src/renderer/core/api';

const editGoalObjective = vi.fn(async (_value: string) => true);

vi.mock('../../../src/renderer/client/composables', () => ({
  useGoalActions: () => ({ editGoalObjective }),
  useConversationStatus: () => ({ status: ref({ cwd: '/workspace' }) }),
}));

vi.mock('../../../src/renderer/markdown', () => ({
  Markdown: { render: () => null },
}));

import GoalPanel from '../../../src/renderer/features/chat/dock/GoalPanel.vue';

let app: App | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  app?.unmount();
  host?.remove();
  vi.unstubAllGlobals();
  editGoalObjective.mockClear();
});

function goalFixture(): AppGoal {
  return {
    goalId: 'g1',
    objective: 'Ship the mobile dock polish',
    status: 'active',
    turnsUsed: 1,
    tokensUsed: 0,
    wallClockMs: 0,
    budget: {
      tokenBudget: null,
      remainingTokens: null,
      turnBudget: null,
      remainingTurns: null,
      wallClockBudgetMs: null,
      remainingWallClockMs: null,
    },
  };
}

async function mountEditor(coarse: boolean): Promise<HTMLTextAreaElement> {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const media = { matches: coarse, media: '', addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false };
  vi.stubGlobal('matchMedia', (query: string) => ({ ...media, media: query }));
  host = document.createElement('div');
  document.body.append(host);
  app = createApp({
    render: () => h(GoalPanel, { goal: goalFixture(), editing: true }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  await nextTick();
  await nextTick();
  const textarea = host.querySelector('textarea');
  if (!textarea) throw new Error('editor textarea not mounted');
  return textarea;
}

function pressEnter(textarea: HTMLTextAreaElement): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
  textarea.dispatchEvent(event);
  return event;
}

describe('GoalPanel editor Enter key', () => {
  it('saves on Enter when the primary pointer is fine', async () => {
    const textarea = await mountEditor(false);
    const event = pressEnter(textarea);
    await vi.waitFor(() => expect(editGoalObjective).toHaveBeenCalledWith('Ship the mobile dock polish'));
    expect(event.defaultPrevented).toBe(true);
  });

  it('keeps Enter as a newline on coarse pointers so touch keyboards can wrap lines', async () => {
    const textarea = await mountEditor(true);
    const event = pressEnter(textarea);
    await nextTick();
    expect(editGoalObjective).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });
});
