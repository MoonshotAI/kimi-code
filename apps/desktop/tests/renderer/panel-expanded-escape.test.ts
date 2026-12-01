// @vitest-environment jsdom
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { createPinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKimiI18n } from '@moonshot-ai/app-i18n';
import { IconResolverKey, openDialogCount, openMenuCount } from '@moonshot-ai/app-ui';

const isMobile = ref(false);

vi.mock('@moonshot-ai/app-client/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/client')>();
  return {
    ...actual,
    useKimiWebClient: () => ({
      activeSessionId: ref('session-1'),
      activeWorkspaceId: ref('workspace-1'),
      status: ref({ cwd: '/workspace' }),
      turns: ref([]),
      selectedDiffPath: ref(null),
      selectedDiffRoot: ref(null),
      fileDiffLoadStartedSeq: ref(0),
      fileDiffLoadedSeq: ref(0),
      loadFileDiff: vi.fn(async () => {}),
      sideChatRunningOf: () => false,
      sideChatSendingOf: () => false,
      sideChatTurnsOf: () => [],
      sideChatTargetsOfSession: () => [],
      closeSideChat: vi.fn(),
      openSideChatOn: vi.fn(async () => ({ target: null, sent: false })),
      startSessionAndOpenSideChat: vi.fn(async () => null),
      auxiliaryConversations: {
        getEntry: vi.fn(() => undefined),
        activate: vi.fn(),
        deactivate: vi.fn(),
        loadOlder: vi.fn(async () => {}),
      },
      activeAppTasks: ref([]),
    }),
  };
});

vi.mock('@moonshot-ai/app-client/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-client/composables')>();
  return {
    ...actual,
    useConfirmDialog: () => ({ confirm: vi.fn(async () => true), isConfirmOpen: ref(false) }),
    useIsMobile: () => isMobile,
  };
});

vi.mock('@moonshot-ai/app-core/composables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@moonshot-ai/app-core/composables')>();
  return { ...actual, useAppearance: () => ({ fontScale: ref('medium') }) };
});

vi.mock('@moonshot-ai/app-markdown', () => ({ Markdown: { render: () => null } }));

vi.mock('../../src/renderer/composables/useNativeTerminal', () => ({
  useNativeTerminal: () => ({
    available: false,
    allTabs: ref([]),
    panelTabOf: () => undefined,
    moveTabToBottom: () => null,
    inspect: () => ({}),
  }),
}));

vi.mock('../../src/renderer/components/browser/PanelBrowserTab.vue', () => ({
  default: defineComponent({ render: () => null }),
}));

vi.mock('../../src/renderer/components/terminal/PanelTermTab.vue', () => ({
  default: defineComponent({ render: () => null }),
}));

vi.mock('../../src/renderer/components/panel/panelComponents', () => ({
  panelComponents: {
    file: defineComponent({ render: () => h('div', { class: 'stub-file-panel' }) }),
    btw: defineComponent({ render: () => h('div', { class: 'stub-btw-panel' }) }),
  },
}));

vi.mock('../../src/renderer/components/panel/panelAdapters', () => ({
  panelTabProps: () => ({}),
}));

import { usePanelTabs } from '@moonshot-ai/app-client/composables';
import { panelApiKey } from '@moonshot-ai/app-client/panel';
import PanelTabs from '../../src/renderer/components/panel/PanelTabs.vue';
import ApprovalCard from '../../src/renderer/components/chat/ApprovalCard.vue';
import { usePanelExpandedEscape } from '../../src/renderer/composables/usePanelExpandedEscape';
import { openBrowserOverlayDialogCount } from '../../src/renderer/lib/browserOverlayDialog';

const PLAN_BLOCK = {
  kind: 'plan_review' as const,
  plan: '# Greeting plan\n\n- Add a greeting file\n',
  path: '/workspace/plans/greeting.md',
};

function createPanelState() {
  return usePanelTabs({
    client: {
      activeSessionId: ref('session-1'),
      activeWorkspaceId: ref('workspace-1'),
      turns: ref([]),
      activeAppTasks: ref([]),
      auxiliaryConversations: {
        getEntry: vi.fn(() => undefined),
        activate: vi.fn(),
        deactivate: vi.fn(),
        loadOlder: vi.fn(async () => {}),
      },
      getDraftPromotion: vi.fn(() => null),
      startSessionAndOpenSideChat: vi.fn(async () => null),
      openSideChatOn: vi.fn(async () => ({ target: null, sent: false })),
      closeSideChat: vi.fn(),
      sideChatTargetsOfSession: vi.fn(() => []),
    } as never,
    sideWidth: ref(280),
    t: (key) => key,
  });
}

function createFilePreviewStub() {
  return {
    previewLoadStartedSeq: ref(0),
    previewLoadedSeq: ref(0),
    previewTarget: ref({ path: '/workspace/plans/greeting.md', content: PLAN_BLOCK.plan }),
    openFilePreview: vi.fn(async () => {}),
    closeFilePreview: vi.fn(),
  } as never;
}

let app: App | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  host = document.createElement('div');
  document.body.append(host);
  isMobile.value = false;
  openDialogCount.value = 0;
  openMenuCount.value = 0;
  openBrowserOverlayDialogCount.value = 0;
});

afterEach(() => {
  app?.unmount();
  app = null;
  host.remove();
  document.body.innerHTML = '';
  localStorage.clear();
  openDialogCount.value = 0;
  openMenuCount.value = 0;
  openBrowserOverlayDialogCount.value = 0;
  vi.unstubAllGlobals();
});

function mountExpandedPlanReview() {
  const panel = createPanelState();
  const anyOverlayOpen = ref(false);
  const composerPopup = ref(false);
  const decide = vi.fn();
  panel.openTab('file', { path: PLAN_BLOCK.path, content: PLAN_BLOCK.plan });
  panel.toggleExpanded();
  const activeTabId = panel.activeTabId.value;

  app = createApp(defineComponent({
    setup() {
      usePanelExpandedEscape({
        isMobile,
        anyOverlayOpen,
        composerPopupOpen: () => composerPopup.value,
        panel,
      });
      return () => h('div', [
        h(PanelTabs, {
          panel,
          sidebarCollapsed: false,
          filePreview: createFilePreviewStub(),
          onOpenMedia: vi.fn(),
          onOpenBtw: vi.fn(),
          onOpenTerm: vi.fn(),
          canOpenTerm: false,
          canOpenBrowser: false,
          browserOccluded: false,
          onQuoteAction: vi.fn(),
        }),
        h(ApprovalCard, {
          block: PLAN_BLOCK,
          requestId: 'req-plan-1',
          onDecide: decide,
        }),
      ]);
    },
  }));
  app.use(createPinia());
  app.use(createKimiI18n({ locale: 'en' }));
  app.provide(IconResolverKey, name => ({ render: () => h('svg', { 'data-icon': name }) }));
  app.provide(panelApiKey, undefined);
  app.mount(host);
  return { panel, anyOverlayOpen, composerPopup, decide, activeTabId };
}

function pressEscape(init: KeyboardEventInit = {}, target: EventTarget = document.body): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe('expanded right panel Escape and restore entry', () => {
  it('collapses the expanded panel before the pending plan review consumes Escape, then preserves plan rejection on the next Escape', async () => {
    const { panel, decide, activeTabId } = mountExpandedPlanReview();
    await nextTick();
    expect(panel.panelExpanded.value).toBe(true);
    expect(host.querySelector('.pt-restore')?.textContent).toContain('Restore panel');
    expect(host.querySelector('.pt-restore kbd')?.textContent).toBe('Esc');

    const first = pressEscape();
    await nextTick();
    expect(first.defaultPrevented).toBe(true);
    expect(panel.panelExpanded.value).toBe(false);
    expect(panel.panelVisible.value).toBe(true);
    expect(panel.activeTabId.value).toBe(activeTabId);
    expect(decide).not.toHaveBeenCalled();
    expect(host.querySelector('.pt-restore')).toBeNull();
    expect(host.querySelector('.appr')).not.toBeNull();

    pressEscape();
    await nextTick();
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledWith({ decision: 'rejected', selectedLabel: 'Reject and Exit' });
  });

  it('restores split view from the in-panel restore button without touching the active tab or pending approval', async () => {
    const { panel, decide, activeTabId } = mountExpandedPlanReview();
    await nextTick();
    const restore = host.querySelector<HTMLButtonElement>('.pt-restore');
    expect(restore).not.toBeNull();
    restore!.click();
    await nextTick();

    expect(panel.panelExpanded.value).toBe(false);
    expect(panel.panelVisible.value).toBe(true);
    expect(panel.activeTabId.value).toBe(activeTabId);
    expect(decide).not.toHaveBeenCalled();
    expect(host.querySelector('.appr')).not.toBeNull();
  });

  it('leaves Escape untouched while focus is in an editable element', async () => {
    const { panel, decide } = mountExpandedPlanReview();
    await nextTick();

    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    editable.tabIndex = 0;
    Object.defineProperty(editable, 'isContentEditable', { get: () => true });
    for (const element of [document.createElement('textarea'), document.createElement('input'), editable]) {
      document.body.append(element);
      element.focus();
      pressEscape({}, element);
      expect(panel.panelExpanded.value).toBe(true);
      expect(decide).not.toHaveBeenCalled();
      element.remove();
    }
    (document.activeElement as HTMLElement | null)?.blur();
  });

  it('leaves Escape untouched when dialogs, menus, overlays, composer popups, or browser overlay dialogs are open', async () => {
    const { panel, anyOverlayOpen, composerPopup, decide } = mountExpandedPlanReview();
    await nextTick();

    openDialogCount.value = 1;
    pressEscape();
    expect(panel.panelExpanded.value).toBe(true);
    expect(decide).not.toHaveBeenCalled();
    openDialogCount.value = 0;

    for (const apply of [
      () => { openMenuCount.value = 1; },
      () => { anyOverlayOpen.value = true; },
      () => { composerPopup.value = true; },
      () => { openBrowserOverlayDialogCount.value = 1; },
    ]) {
      apply();
      pressEscape();
      expect(panel.panelExpanded.value).toBe(true);
      openMenuCount.value = 0;
      anyOverlayOpen.value = false;
      composerPopup.value = false;
      openBrowserOverlayDialogCount.value = 0;
    }
  });

  it('leaves Escape untouched for terminal targets, side-chat tabs, IME composition, modifiers, repeat, and window-captured menus', async () => {
    const { panel } = mountExpandedPlanReview();
    await nextTick();

    const terminal = document.createElement('div');
    terminal.className = 'terminal-host';
    const terminalInput = document.createElement('canvas');
    terminal.append(terminalInput);
    host.append(terminal);
    pressEscape({}, terminalInput);
    expect(panel.panelExpanded.value).toBe(true);
    terminal.remove();

    for (const init of [
      { isComposing: true },
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { shiftKey: true },
      { repeat: true },
    ] satisfies KeyboardEventInit[]) {
      pressEscape(init);
      expect(panel.panelExpanded.value).toBe(true);
    }

    const imeEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    Object.defineProperty(imeEvent, 'keyCode', { value: 229 });
    document.body.dispatchEvent(imeEvent);
    expect(panel.panelExpanded.value).toBe(true);

    const onWindowMenuEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', onWindowMenuEscape, true);
    pressEscape();
    expect(panel.panelExpanded.value).toBe(true);
    window.removeEventListener('keydown', onWindowMenuEscape, true);

    panel.openTab('btw', { parentId: 'session-1', agentId: 'btw-1', seq: 1 });
    panel.panelExpanded.value = true;
    await nextTick();
    pressEscape();
    expect(panel.panelExpanded.value).toBe(true);

    isMobile.value = true;
    panel.activateTab(panel.panelTabs.value[0]!.id);
    panel.panelExpanded.value = true;
    await nextTick();
    expect(host.querySelector('.pt-restore')).toBeNull();
    pressEscape();
    expect(panel.panelExpanded.value).toBe(true);
  });
});
