// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey } from '@moonshot-ai/app-ui';
import type { AppGoal } from '@moonshot-ai/app-core/api';

const goal = ref<AppGoal | null>(null);
const controlGoal = vi.fn();
const confirm = vi.fn(async (_options: { message: string; confirmLabel: string; cancelLabel: string }) => false);

vi.mock('@moonshot-ai/app-client/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/client')>();
  return {
    ...actual,
    useKimiWebClient: () => ({
      goal,
      planMode: ref(false),
      planArmed: ref(false),
      status: ref({ cwd: '/workspace' }),
      activeSessionId: ref('s1'),
      activeSessionWorktree: ref(undefined),
      controlGoal,
      togglePlanMode: vi.fn(),
      cancelTask: vi.fn(),
      dismissQuestion: vi.fn(),
    }),
  };
});

vi.mock('@moonshot-ai/app-client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/composables')>();
  return {
    ...actual,
    useConfirmDialog: () => ({ confirm, isConfirmOpen: ref(false) }),
    useAppDialogs: () => ({ anyOverlayOpen: ref(false) }),
  };
});

vi.mock('@moonshot-ai/app-core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-core')>();
  return { ...actual, useAppearance: () => ({ fontScale: ref('medium') }) };
});

vi.mock('@moonshot-ai/app-components', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-components')>();
  const vue = await import('vue');
  return { ...actual, Composer: { render: () => vue.h('div', { class: 'composer-stub' }) } };
});

vi.mock('@moonshot-ai/app-markdown', () => ({ Markdown: { render: () => null } }));

import { panelApiKey } from '@moonshot-ai/app-client/panel';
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
