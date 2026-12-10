// @vitest-environment jsdom
import { createApp, h, nextTick, ref, shallowRef, Teleport, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey, UiDocumentKey } from '@moonshot-ai/app-ui';

vi.mock('@moonshot-ai/app-client/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/client')>();
  return {
    ...actual,
    useKimiWebClient: () => ({
      goal: ref(null),
      activeSessionId: ref(undefined),
      activeSessionWorktree: ref(undefined),
      planMode: ref(false),
      planArmed: ref(false),
      status: ref({ cwd: '/workspace' }),
      controlGoal: vi.fn(),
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
    useConfirmDialog: () => ({ confirm: vi.fn(), isConfirmOpen: ref(false) }),
    useAppDialogs: () => ({ anyOverlayOpen: ref(false) }),
  };
});

vi.mock('@moonshot-ai/app-core/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-core/composables')>();
  return { ...actual, useAppearance: () => ({ fontScale: ref('medium') }) };
});

vi.mock('@moonshot-ai/app-components', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-components')>();
  return { ...actual, Composer: { render: () => null } };
});

vi.mock('@moonshot-ai/app-markdown', () => ({ Markdown: { render: () => null } }));

import { panelApiKey } from '@moonshot-ai/app-client/panel';
import ChatDock from '../../src/renderer/components/chat/ChatDock.vue';
import ApprovalCard from '../../src/renderer/components/chat/ApprovalCard.vue';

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
  it('moves approval shortcuts with the chat document and leaves the old document inactive', async () => {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const childDocument = frame.contentDocument!;
    const owner = shallowRef(document);
    const decisions = vi.fn();
    app = createApp({
      render: () => h(Teleport, { to: owner.value.body }, h(ApprovalCard, {
        block: approval('approval-1').block,
        onDecide: decisions,
      })),
    });
    app.use(createKimiI18n({ locale: 'en' }));
    app.provide(IconResolverKey, name => ({ render: () => h('svg', { 'data-icon': name }) }));
    app.provide(UiDocumentKey, owner);
    app.mount(host);
    await nextTick();
    owner.value = childDocument;
    await nextTick();
    pressKey('1');
    expect(decisions).not.toHaveBeenCalled();
    childDocument.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true }));
    expect(decisions).toHaveBeenCalledExactlyOnceWith({ decision: 'approved' });
    owner.value = document;
    await nextTick();
    decisions.mockClear();
    childDocument.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true, cancelable: true }));
    expect(decisions).not.toHaveBeenCalled();
    frame.remove();
  });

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
});

it('releases document shortcuts for the task view while approval and a work panel remain pending', async () => {
  const inactive = ref(false);
  const decisions = vi.fn();
  const close = vi.fn();
  app = createApp({ render: () => h('div', [
    h('button', { id: 'task-action' }, 'Task action'),
    h(ChatDock, {
      inactive: inactive.value, dockPanel: 'todos', bashTasks: [], subagentTasks: [], bashRunning: 0,
      subagentRunning: 0, todoDoneCount: 0, hasDockWork: true, todos: [],
      pendingApproval: approval('pending'), onApproval: decisions, 'onClose-dock-panel': close,
    }),
  ]) });
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, name => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.mount(host);
  inactive.value = true;
  await nextTick();
  for (const init of [{ key: '1' }, { key: '2' }, { key: '3' }, { key: '4' }, { key: 'Enter' },
    { key: 'Enter', ctrlKey: true }, { key: 'Enter', metaKey: true }, { key: 'Escape' }]) {
    expect(document.dispatchEvent(new KeyboardEvent('keydown', { ...init, bubbles: true, cancelable: true }))).toBe(true);
  }
  const action = host.querySelector<HTMLButtonElement>('#task-action')!;
  const received = vi.fn();
  action.addEventListener('keydown', received);
  action.focus();
  expect(action.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))).toBe(true);
  expect(received).toHaveBeenCalledOnce();
  expect(decisions).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(host.querySelector('textarea')).toBeNull();
  inactive.value = false;
  await nextTick();
  pressKey('2');
  expect(decisions).toHaveBeenCalledExactlyOnceWith('pending', { decision: 'approved', scope: 'session' });
});
