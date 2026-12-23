// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';
import type { AppSessionWorktree } from '../../src/renderer/core/api';

const worktree = ref<AppSessionWorktree | undefined>(undefined);
const actions = {
  retrySessionWorktree: vi.fn(async () => true),
  cancelSessionWorktree: vi.fn(async () => true),
  useLocalForSessionWorktree: vi.fn(async () => true),
  recreateSessionWorktree: vi.fn(async () => true),
};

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
      goal: ref(null),
      activeSessionId: ref('s1'),
      activeSessionWorktree: worktree,
      ...actions,
    }),
  };
});

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  return {
    ...actual,
    useConfirmDialog: () => ({ confirm: vi.fn(), isConfirmOpen: ref(false) }),
    useAppDialogs: () => ({ anyOverlayOpen: ref(false) }),
    useConversationStatus: () => ({ status: ref({ cwd: '/workspace' }) }),
    useGoalActions: () => ({ controlGoal: vi.fn() }),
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

import { registerWorktreeSettingsOpener } from '../../src/renderer/client/composables';
import { panelApiKey } from '../../src/renderer/client/panel';
import { worktreeSetup } from '../../src/renderer/client/testing';
import DesktopChatDock from '../../src/renderer/components/chat/ChatDock.vue';

let app: App | null = null;
let host: HTMLDivElement;

async function mountDock(): Promise<void> {
  app = createApp({
    render: () =>
      h(DesktopChatDock, {
        dockPanel: null,
        bashTasks: [],
        subagentTasks: [],
        bashRunning: 0,
        subagentRunning: 0,
        todoDoneCount: 0,
        hasDockWork: false,
        todos: [],
      }),
  });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, (name: string) => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.provide(panelApiKey, undefined);
  app.mount(host);
  await nextTick();
}

async function press(action: string): Promise<void> {
  const found = host.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`);
  if (!found) throw new Error(`Missing action: ${action}`);
  found.click();
  await nextTick();
  await Promise.resolve();
  await nextTick();
}

async function show(next: AppSessionWorktree): Promise<void> {
  worktree.value = next;
  await nextTick();
}

const composer = () => host.querySelector<HTMLElement>('.composer-stub')!;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  for (const mock of Object.values(actions)) mock.mockClear();
  worktree.value = undefined;
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

describe('desktop ChatDock worktree cards', () => {
  it('replaces the composer with a decision card and maps its buttons to worktree actions', async () => {
    worktree.value = { setup: worktreeSetup({ status: 'failed', failure: { kind: 'fetch_failed' } }) };
    await mountDock();

    expect(host.querySelector('[data-worktree-card="fetchFailed"]')).not.toBeNull();
    expect(composer().style.display).toBe('none');

    await press('retry');
    expect(actions.retrySessionWorktree).toHaveBeenLastCalledWith('s1');
    await press('createFromLocal');
    expect(actions.retrySessionWorktree).toHaveBeenLastCalledWith('s1', { useRemote: false });

    await show({
      setup: worktreeSetup({ status: 'failed', failure: { kind: 'conflict', remoteRef: 'origin/main', conflictFiles: ['a.ts'] } }),
    });
    await press('createFromRemote');
    expect(actions.retrySessionWorktree).toHaveBeenLastCalledWith('s1', { useRemote: true, includeLocalChanges: false });

    const openSettings = vi.fn();
    registerWorktreeSettingsOpener(openSettings);
    await show({ setup: worktreeSetup({ status: 'failed', failure: { kind: 'disk_full' } }) });
    await press('manage');
    expect(openSettings).toHaveBeenCalledTimes(1);
    await press('useLocal');
    expect(actions.useLocalForSessionWorktree).toHaveBeenCalledWith('s1');

    await show({ setup: worktreeSetup({ status: 'local' }) });
    expect(host.querySelector('[data-worktree-card]')).toBeNull();
    expect(composer().style.display).toBe('');
  });

  it('replaces the composer with the invalid card and recreates inside it', async () => {
    worktree.value = { path: '/w', branch: 'kimi/1', missing: true, setup: worktreeSetup() };
    await mountDock();

    expect(host.querySelector('[data-worktree-invalid="missing"]')).not.toBeNull();
    expect(host.querySelector('[data-worktree-card]')).toBeNull();
    expect(composer().style.display).toBe('none');
    await press('recreate');
    expect(actions.recreateSessionWorktree).toHaveBeenCalledWith('s1');

    await show({
      branch: 'kimi/1',
      missing: true,
      setup: worktreeSetup({ purpose: 'recreate', status: 'running', steps: [{ kind: 'create', state: 'running', command: 'git worktree add /w kimi/1' }] }),
    });
    expect(host.querySelector('[data-worktree-invalid="recreating"] .wcc-command')?.textContent).toBe('git worktree add /w kimi/1');
    expect(composer().style.display).toBe('none');
    await press('stop');
    expect(actions.cancelSessionWorktree).toHaveBeenCalledWith('s1');

    await show({ branch: 'kimi/1', missing: true, setup: worktreeSetup({ purpose: 'recreate', status: 'stopped', stoppedStep: 'create' }) });
    expect(host.querySelector('[data-worktree-invalid="stopped"]')).not.toBeNull();
    await press('retry');
    expect(actions.retrySessionWorktree).toHaveBeenLastCalledWith('s1');

    await show({ path: '/w', branch: 'kimi/1', setup: worktreeSetup({ purpose: 'recreate' }) });
    expect(host.querySelector('[data-worktree-invalid]')).toBeNull();
    expect(composer().style.display).toBe('');
  });
});
