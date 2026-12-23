// @vitest-environment jsdom
import { createApp, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '../../src/renderer/i18n';
import { IconResolverKey } from '../../src/renderer/ui';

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
      activeSessionId: ref(undefined),
    }),
  };
});

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const vue = await import('vue');
  const actual = await importOriginal<typeof import('../../src/renderer/client/composables')>();
  return {
    ...actual,
    useConfirmDialog: () => ({ confirm: vi.fn(), isConfirmOpen: ref(false) }),
    useAppDialogs: () => ({ anyOverlayOpen: ref(false) }),
    useConversationStatus: () => ({ status: ref({ cwd: '/workspace' }) }),
    useGoalActions: () => ({ controlGoal: vi.fn() }),
    useConversationViews: () => ({ goal: vue.ref(null) }),
    useActiveSession: () => ({ activeSessionWorktree: vue.ref(undefined) }),
  };
});

vi.mock('../../src/renderer/core/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/core/composables')>();
  return { ...actual, useAppearance: () => ({ fontScale: ref('medium') }) };
});

vi.mock('../../src/renderer/features', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/renderer/features')>();
  return { ...actual, Composer: { render: () => null } };
});

vi.mock('../../src/renderer/markdown', () => ({ Markdown: { render: () => null } }));

import { panelApiKey } from '../../src/renderer/client/panel';
import { buildApprovalBlock } from '../../src/renderer/core/client';
import ChatDock from '../../src/renderer/components/chat/ChatDock.vue';

const FEEDBACK = 'Put it in the README instead';
const approval = (approvalId: string) => ({
  approvalId,
  block: { kind: 'shell' as const, command: 'echo hello', language: 'bash' },
});

let app: App | null = null;
let host: HTMLDivElement;

function button(label: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find(item => item.textContent?.includes(label));
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

function pressKey(key: string): void {
  document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
});

describe('ChatDock pending approvals', () => {
  it('shows the requesting subagent beside its complete command and approves that request', async () => {
    const command = 'echo audited > audit.txt';
    const decisions = vi.fn();
    app = createApp({
      render: () => h(ChatDock, {
        dockPanel: null,
        bashTasks: [],
        subagentTasks: [],
        bashRunning: 0,
        subagentRunning: 0,
        todoDoneCount: 0,
        hasDockWork: false,
        todos: [],
        pendingApproval: {
          approvalId: 'audit-approval',
          agentName: 'Audit files',
          block: { kind: 'shell', command },
        },
        onApproval: decisions,
      }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, name => ({ render: () => h('svg', { 'data-icon': name }) }));
    app.provide(panelApiKey, undefined);
    app.mount(host);
    await nextTick();

    expect(host.textContent).toContain('Run command?');
    expect(host.textContent).toContain('sub agent · Audit files');
    expect(host.textContent).toContain(`$ ${command}`);
    const approve = [...host.querySelectorAll('button')].find(item => item.textContent?.includes('Approve') && !item.textContent.includes('session'))!;
    approve.click();
    await nextTick();
    expect(decisions).toHaveBeenCalledExactlyOnceWith('audit-approval', { decision: 'approved' });
  });

  it.each([
    {
      asked: 'the goal the agent wants to pursue',
      toolName: 'CreateGoal',
      action: 'Creating a goal',
      display: { kind: 'goal_start', objective: 'Drop the unused tables', completionCriterion: 'CI is green', mode: 'manual' },
      shown: ['Start goal?', 'Drop the unused tables', 'Done when: CI is green'],
      minimized: 'Drop the unused tables',
    },
    {
      asked: 'which skill will run',
      toolName: 'Skill',
      action: 'Invoke skill',
      display: { kind: 'skill_call', skill_name: 'deploy-prod', args: '--force' },
      shown: ['skill', 'deploy-prod', '--force'],
      minimized: 'deploy-prod',
    },
    {
      asked: 'which subagent will start and what it was told',
      toolName: 'Agent',
      action: 'Launching coder agent',
      display: { kind: 'agent_call', agent_name: 'coder', prompt: 'Delete the old branches' },
      shown: ['sub agent', 'coder', 'Delete the old branches'],
      minimized: 'coder',
    },
  ])('shows $asked, also while the card is minimized', async ({ toolName, action, display, shown, minimized }) => {
    app = createApp({
      render: () => h(ChatDock, {
        dockPanel: null,
        bashTasks: [],
        subagentTasks: [],
        bashRunning: 0,
        subagentRunning: 0,
        todoDoneCount: 0,
        hasDockWork: false,
        todos: [],
        pendingApproval: {
          approvalId: 'approval-1',
          block: buildApprovalBlock({
            approvalId: 'approval-1', sessionId: 'session-1', toolCallId: 'call-1', toolName, action, display,
          }),
        },
        onApproval: vi.fn(),
      }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, name => ({ render: () => h('svg', { 'data-icon': name }) }));
    app.provide(panelApiKey, undefined);
    app.mount(host);
    await nextTick();

    for (const text of shown) expect(host.textContent).toContain(text);

    host.querySelector<HTMLButtonElement>('button[aria-label="Minimize"]')!.click();
    await nextTick();
    expect(host.querySelector('.apeek')?.textContent).toBe(minimized);
  });

  it('keeps an open feedback form across a reset and re-add, and a resolved approval stays gone', async () => {
    const current = ref<ReturnType<typeof approval> | undefined>(approval('approval-1'));
    const decisions: unknown[][] = [];
    app = createApp({
      setup: () => () => h(ChatDock, {
        dockPanel: null,
        bashTasks: [],
        subagentTasks: [],
        bashRunning: 0,
        subagentRunning: 0,
        todoDoneCount: 0,
        hasDockWork: false,
        todos: [],
        pendingApproval: current.value,
        onApproval: (...args: unknown[]) => decisions.push(args),
      }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, name => ({ render: () => h('svg', { 'data-icon': name }) }));
    app.provide(panelApiKey, undefined);
    app.mount(host);
    await nextTick();

    button('Feedback').click();
    await nextTick();
    const textarea = host.querySelector('textarea')!;
    textarea.value = FEEDBACK;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    current.value = undefined;
    await nextTick();
    expect(host.querySelector('.appr')).toBeNull();
    pressKey('1');
    expect(decisions).toEqual([]);

    current.value = approval('approval-1');
    await nextTick();
    await nextTick();
    expect(host.querySelector('textarea')?.value).toBe(FEEDBACK);
    expect(document.activeElement).toBe(host.querySelector('textarea'));

    (await vi.waitFor(() => button('Reject with feedback'))).click();
    await nextTick();
    expect(decisions).toEqual([['approval-1', { decision: 'rejected', feedback: FEEDBACK }]]);

    current.value = undefined;
    await nextTick();
    expect(host.querySelector('.appr')).toBeNull();
    pressKey('1');
    expect(decisions).toHaveLength(1);

    current.value = approval('approval-2');
    await nextTick();
    expect(host.querySelector('textarea')).toBeNull();
    pressKey('1');
    expect(decisions[1]).toEqual(['approval-2', { decision: 'approved' }]);
  });

  it('renders todo approval blocks as a semantic list with non-text StatusGlyph markers', async () => {
    app = createApp({
      render: () => h(ChatDock, {
        dockPanel: null,
        bashTasks: [],
        subagentTasks: [],
        bashRunning: 0,
        subagentRunning: 0,
        todoDoneCount: 0,
        hasDockWork: false,
        todos: [],
        pendingApproval: {
          approvalId: 'todo-approval',
          block: {
            kind: 'todo',
            items: [
              { title: 'Audit existing lists', status: 'completed' },
              { title: 'Implement semantic list markup', status: 'in_progress' },
              { title: 'Verify screenshot rendering across themes', status: 'pending' },
            ],
          },
        },
        onApproval: vi.fn(),
      }),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, name => ({ render: () => h('svg', { 'data-icon': name }) }));
    app.provide(panelApiKey, undefined);
    app.mount(host);
    await nextTick();

    const list = host.querySelector('ul.body-todo');
    expect(list).not.toBeNull();
    const items = [...list!.querySelectorAll(':scope > li.todo-item')];
    expect(items).toHaveLength(3);
    expect(items.map(item => item.textContent?.trim())).toEqual([
      'Audit existing lists',
      'Implement semantic list markup',
      'Verify screenshot rendering across themes',
    ]);
    expect(list!.textContent).not.toMatch(/[✓○]/);

    expect(items[0]!.querySelector('.status-glyph.s-done[aria-hidden="true"] [data-icon="circle-check-filled"]')).not.toBeNull();
    expect(items[0]!.querySelector('.todo-title.todo-done')).not.toBeNull();
    expect(items[1]!.querySelector('.status-glyph.s-run[aria-hidden="true"] .ui-spinner')).not.toBeNull();
    expect(items[1]!.querySelector('.todo-title.todo-done')).toBeNull();
    expect(items[2]!.querySelector('.status-glyph.s-pending[aria-hidden="true"] [data-icon="circle-empty"]')).not.toBeNull();
  });
});
