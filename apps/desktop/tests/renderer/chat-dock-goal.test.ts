// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import type { AppGoal } from '../../src/renderer/core/api';

const goal = ref<AppGoal | null>(null);
const controlGoal = vi.fn();
const confirm = vi.fn(async (_options: { message: string; confirmLabel: string; cancelLabel: string }) => false);

vi.mock('../../src/renderer/client/stores', async (importOriginal) => {
  const vue = await import('vue');
  return {
    ...(await importOriginal<typeof import('../../src/renderer/client/stores')>()),
    modeStore: () => vue.reactive({ planMode: vue.ref(false), planArmed: vue.ref(false), togglePlanMode: vi.fn() }),
  };
});
vi.mock('../../src/renderer/client/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/client')>();
  return {
    ...actual,
    useKimiWebClient: () => ({
      activeSessionId: ref('s1'),
    }),
  };
});

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const vue = await import('vue');
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  return {
    ...actual,
    useConfirmDialog: () => ({ confirm, isConfirmOpen: ref(false) }),
    useAppDialogs: () => ({ anyOverlayOpen: ref(false) }),
    useConversationStatus: () => ({ status: ref({ cwd: '/workspace' }) }),
    useGoalActions: () => ({ controlGoal }),
    useConversationViews: () => ({ goal }),
    useActiveSession: () => ({ activeSessionWorktree: vue.ref(undefined) }),
  };
});

vi.mock('../../src/renderer/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/core')>();
  return { ...actual, useAppearance: () => ({ fontScale: ref('medium') }) };
});

vi.mock('../../src/renderer/features', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/features')>();
  const vue = await import('vue');
  return { ...actual, Composer: { render: () => vue.h('div', { class: 'composer-stub' }) } };
});

vi.mock('../../src/renderer/markdown', () => ({ Markdown: { render: () => null } }));

import { panelApiKey } from '../../src/renderer/client/panel';
import DesktopChatDock from '../../src/renderer/components/chat/ChatDock.vue';

let app: App | null = null;
let host: HTMLDivElement;

function activeGoal(): AppGoal {
  return {
    goalId: 'g1',
    objective: 'Tag the release in git',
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
      overBudget: false,
    },
  };
}

async function mountGoalPanel(): Promise<void> {
  app = createApp({
    render: () =>
      h(DesktopChatDock, {
        dockPanel: 'goal',
        bashTasks: [],
        subagentTasks: [],
        bashRunning: 0,
        subagentRunning: 0,
        todoDoneCount: 0,
        hasDockWork: true,
        todos: [],
      }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.provide(panelApiKey, undefined);
  app.mount(host);
  await nextTick();
}

async function pressCancel(): Promise<void> {
  const cancel = host.querySelector<HTMLButtonElement>('.panel-goal button[aria-label="Cancel"]');
  if (!cancel) throw new Error('Missing the Cancel button in the goal panel');
  cancel.click();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  controlGoal.mockClear();
  confirm.mockClear();
  goal.value = activeGoal();
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

describe('desktop ChatDock goal cancel', () => {
  it('asks before cancelling and keeps the goal when the user answers No', async () => {
    confirm.mockResolvedValueOnce(false);
    await mountGoalPanel();

    await pressCancel();

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({
      message: 'Cancel this goal? It cannot be resumed afterwards.',
      confirmLabel: 'Yes',
      cancelLabel: 'No',
    });
    expect(controlGoal).not.toHaveBeenCalled();
  });

  it('cancels the goal once the user answers Yes', async () => {
    confirm.mockResolvedValueOnce(true);
    await mountGoalPanel();

    await pressCancel();

    expect(controlGoal).toHaveBeenCalledTimes(1);
    expect(controlGoal).toHaveBeenCalledWith('cancel');
  });
});
