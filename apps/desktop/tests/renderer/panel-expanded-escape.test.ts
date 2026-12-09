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
      mainView: ref('chat'),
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

vi.mock('@moonshot-ai/app-markdown', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@moonshot-ai/app-markdown')>()),
  Markdown: { render: () => null },
}));

vi.mock('../../src/renderer/composables/useNativeTerminal', () => ({
  useNativeTerminal: () => ({
    available: false,
    allTabs: ref([]),
    panelTabOf: () => undefined,
    moveTabToBottom: () => null,
    inspect: () => ({}),
  }),
}));

vi.mock('../../src/renderer/lib/browserOverlayMenu', () => ({
  registerBrowserOverlayMenu: () => ({
    available: false,
    open: ref(false),
    dispose() {},
    close() {},
    toggle() {},
    show() {},
    refresh() {},
  }),
}));

vi.mock('../../src/renderer/components/terminal/PanelTermTab.vue', () => ({
  default: defineComponent({ render: () => null }),
}));

vi.mock('../../src/renderer/components/panel/FilePreviewTab.vue', () => ({
  default: defineComponent({ render: () => h('div', { class: 'stub-file-panel' }) }),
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
import { destroyTableSelections, ensureTableSelection } from '../../../../packages/app-markdown/src/lib/tableSelection';
import { ensureLinkTooltip, hideLinkTooltipIfAnchorWithin } from '../../../../packages/app-markdown/src/lib/linkTooltip';
import { startMentionTooltip } from '@moonshot-ai/app-composer/transcript';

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
  vi.useRealTimers();
});

function mountExpandedPlanReview(withApproval = true) {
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
        withApproval
          ? h(ApprovalCard, {
            block: PLAN_BLOCK,
            requestId: 'req-plan-1',
            onDecide: decide,
          })
          : null,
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

function buttonIn(scope: ParentNode, label: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll('button')].find(item => item.textContent?.includes(label));
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

describe('expanded right panel Escape and restore entry', () => {
  it('lets the open preview conversation handle Escape before restoring the file panel', async () => {
    const { panel } = mountExpandedPlanReview(false);
    await nextTick();
    const conversation = document.createElement('section');
    conversation.dataset.previewChatOpen = 'true';
    const button = document.createElement('button');
    conversation.append(button);
    host.querySelector('.pfc-host')!.append(conversation);
    const onEscape = vi.fn((event: Event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    });
    conversation.addEventListener('keydown', onEscape);

    const event = pressEscape({}, button);
    expect(onEscape).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);
    expect(panel.panelExpanded.value).toBe(true);

    conversation.remove();
    pressEscape();
    expect(panel.panelExpanded.value).toBe(false);
  });

  it('collapses the expanded panel before the pending plan review consumes Escape, then preserves plan rejection on the next Escape', async () => {
    const { panel, decide, activeTabId } = mountExpandedPlanReview();
    await nextTick();
    expect(panel.panelExpanded.value).toBe(true);
    expect(host.querySelector('.pt-restore')).toBeNull();
    expect(host.querySelector('.ptb-tail button[aria-label="Restore panel"]')).not.toBeNull();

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

  it('restores split view from the toolbar button without touching the active tab or pending approval', async () => {
    const { panel, decide, activeTabId } = mountExpandedPlanReview();
    await nextTick();
    expect(host.querySelector('.pt-restore')).toBeNull();
    const restore = host.querySelector<HTMLButtonElement>('.ptb-tail button[aria-label="Restore panel"]');
    expect(restore).not.toBeNull();
    restore!.click();
    await nextTick();

    expect(panel.panelExpanded.value).toBe(false);
    expect(panel.panelVisible.value).toBe(true);
    expect(panel.activeTabId.value).toBe(activeTabId);
    expect(decide).not.toHaveBeenCalled();
    expect(host.querySelector('.appr')).not.toBeNull();
    expect(host.querySelector('.ptb-tail button[aria-label="Expand panel"]')).not.toBeNull();
  });

  it('clears a selected Markdown table on the first Escape without rejecting the pending plan, then collapses on the next', async () => {
    const { panel, decide } = mountExpandedPlanReview();
    await nextTick();

    const md = document.createElement('div');
    md.className = 'md';
    const wrapper = document.createElement('div');
    wrapper.className = 'table-node-wrapper';
    wrapper.innerHTML = '<table><thead><tr><th>Step</th></tr></thead><tbody><tr><td>Create greeting</td></tr></tbody></table>';
    md.append(wrapper);
    host.querySelector('.pt-body')!.append(md);
    ensureTableSelection(wrapper, { selectColumn: 'Select column' });
    wrapper.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }));
    wrapper.focus();
    expect(wrapper.classList.contains('md-table-has-selection')).toBe(true);

    pressEscape({}, wrapper);
    expect(wrapper.classList.contains('md-table-has-selection')).toBe(false);
    expect(panel.panelExpanded.value).toBe(true);
    expect(decide).not.toHaveBeenCalled();

    pressEscape({}, wrapper);
    expect(panel.panelExpanded.value).toBe(false);
    expect(decide).not.toHaveBeenCalled();

    pressEscape({}, wrapper);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(decide).toHaveBeenCalledWith({ decision: 'rejected', selectedLabel: 'Reject and Exit' });
    destroyTableSelections(md);
    md.remove();
  });

  it('lets a focused Markdown link tooltip dismiss on the first Escape without rejecting the pending plan', async () => {
    vi.useFakeTimers();
    ensureLinkTooltip();
    const { panel, decide } = mountExpandedPlanReview();
    await nextTick();

    const md = document.createElement('div');
    md.className = 'md';
    const link = document.createElement('a');
    link.href = 'https://example.com/docs';
    link.textContent = 'Docs';
    md.append(link);
    host.querySelector('.pt-body')!.append(md);

    document.body.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
    link.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 20, clientY: 20 }));
    vi.advanceTimersByTime(200);
    link.focus();
    expect(link.getAttribute('aria-describedby')).toBe('md-link-tip-text');
    expect(document.querySelector('.md-link-tip--visible')).not.toBeNull();

    pressEscape({}, link);
    expect(link.getAttribute('aria-describedby')).toBeNull();
    expect(document.querySelector('.md-link-tip--visible')).toBeNull();
    expect(panel.panelExpanded.value).toBe(true);
    expect(decide).not.toHaveBeenCalled();

    pressEscape({}, link);
    expect(panel.panelExpanded.value).toBe(false);
    expect(decide).not.toHaveBeenCalled();
    hideLinkTooltipIfAnchorWithin(md);
    md.remove();
  });

  it('cancels the approval feedback editor on Escape when focus is on its action buttons', async () => {
    const { panel, decide } = mountExpandedPlanReview();
    await nextTick();

    buttonIn(host, 'Revise').click();
    await nextTick();
    expect(host.querySelector('.appr .ab.has-feedback')).not.toBeNull();

    const cancel = await vi.waitFor(() => buttonIn(host, 'Cancel'));
    cancel.focus();
    pressEscape({}, cancel);
    await nextTick();
    expect(host.querySelector('.appr .ab.has-feedback')).toBeNull();
    expect(panel.panelExpanded.value).toBe(true);
    expect(decide).not.toHaveBeenCalled();

    pressEscape({}, host.querySelector('.appr')!);
    expect(panel.panelExpanded.value).toBe(false);
    expect(decide).not.toHaveBeenCalled();
  });

  it('dismisses a visible mention tooltip on the first Escape before collapsing the panel', async () => {
    vi.useFakeTimers();
    const stopMentionTooltip = startMentionTooltip({});
    const { panel, decide } = mountExpandedPlanReview();
    await nextTick();

    const pill = document.createElement('span');
    pill.className = 'mention-pill';
    pill.tabIndex = 0;
    pill.dataset.mentionKind = 'file';
    pill.dataset.mentionName = 'greeting.ts';
    pill.dataset.mentionPath = 'src/greeting.ts';
    pill.textContent = 'greeting.ts';
    host.querySelector('.pt-body')!.append(pill);

    document.body.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 10, clientY: 10 }));
    pill.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 20, clientY: 20 }));
    vi.advanceTimersByTime(200);
    pill.focus();
    expect(pill.getAttribute('aria-describedby')).toBe('mention-tip');
    expect(document.querySelector('.mention-tip.positioned')).not.toBeNull();

    pressEscape({}, pill);
    expect(pill.getAttribute('aria-describedby')).toBeNull();
    expect(document.querySelector('.mention-tip.positioned')).toBeNull();
    expect(panel.panelExpanded.value).toBe(true);
    expect(decide).not.toHaveBeenCalled();

    pressEscape({}, pill);
    expect(panel.panelExpanded.value).toBe(false);
    expect(decide).not.toHaveBeenCalled();
    stopMentionTooltip();
    pill.remove();
  });

  it('places the restore action inside the browser toolbar instead of the masked native viewport', async () => {
    const { panel, decide } = mountExpandedPlanReview();
    await nextTick();

    const browserTab = panel.openTab('browser', { browserId: 'browser-1' });
    panel.panelExpanded.value = true;
    await nextTick();

    expect(host.querySelector('.pt-restore')).toBeNull();
    const toolbarRestore = host.querySelector<HTMLButtonElement>('.pb-toolbar .pb-restore');
    expect(toolbarRestore).not.toBeNull();
    expect(toolbarRestore!.textContent).toContain('Restore panel');
    expect(toolbarRestore!.textContent).not.toContain('Esc');

    toolbarRestore!.click();
    await nextTick();
    expect(panel.panelExpanded.value).toBe(false);
    expect(panel.panelVisible.value).toBe(true);
    expect(panel.activeTabId.value).toBe(browserTab.id);
    expect(decide).not.toHaveBeenCalled();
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
