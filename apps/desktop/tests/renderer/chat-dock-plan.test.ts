// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import type { SessionPlan } from '../../src/renderer/core/api';

vi.mock('../../src/renderer/client/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/client')>();
  return {
    ...actual,
    useKimiWebClient: () => ({
      goal: ref(null),
      planMode: ref(false),
      planArmed: ref(false),
      status: ref({ cwd: '/workspace' }),
      activeSessionId: ref('s1'),
      activeSessionWorktree: ref(undefined),
      controlGoal: vi.fn(),
      togglePlanMode: vi.fn(),
    }),
  };
});

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  return {
    ...actual,
    useConfirmDialog: () => ({ confirm: vi.fn(), isConfirmOpen: ref(false) }),
    useAppDialogs: () => ({ anyOverlayOpen: ref(false) }),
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

import { panelApiKey, type PanelApi } from '../../src/renderer/client/panel';
import ChatDock from '../../src/renderer/components/chat/ChatDock.vue';

let app: App | null = null;
let host: HTMLDivElement;
const openFile = vi.fn();

async function openPlanFrom(sessionPlans: Record<string, SessionPlan>): Promise<void> {
  app = createApp({
    render: () =>
      h(ChatDock, {
        dockPanel: 'plan',
        sessionPlans,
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
  app.provide(panelApiKey, { openFile, isExpanded: () => false, pfcHost: () => null } as unknown as PanelApi);
  app.mount(host);
  await nextTick();
  host.querySelector<HTMLButtonElement>('button[aria-label="Open in the side panel"]')!.click();
  await nextTick();
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  openFile.mockClear();
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  vi.unstubAllGlobals();
});

it('opens the newest plan of the conversation, with the text the user was shown', async () => {
  await openPlanFrom({
    first: { toolCallId: 'first', path: '/plans/first.md', plan: '# First draft', review: { state: 'rejected' } },
    second: { toolCallId: 'second', path: '/plans/second.md', plan: '# Second draft', review: { state: 'pending' } },
  });

  expect(openFile.mock.calls).toEqual([[{ path: '/plans/second.md', content: '# Second draft' }]]);
});
