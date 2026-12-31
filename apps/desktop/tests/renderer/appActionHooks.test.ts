// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia';
import { createApp, defineComponent, h, nextTick, ref, type App } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ activeId: undefined as unknown as { value: string }, sessions: undefined as unknown as { value: { id: string }[] }, archive: vi.fn() }));

vi.mock('../../src/renderer/client/composables', async (importOriginal) => {
  const vue = await import('vue');
  session.activeId = vue.ref('s1');
  session.sessions = vue.ref([{ id: 's1' }, { id: 's2' }]);
  return {
    ...(await importOriginal<typeof import('../../src/renderer/client/composables')>()),
    useActiveSession: () => ({ activeSessionId: session.activeId }),
    useSessionViews: () => ({ sessions: session.sessions, activeSessionArchived: vue.ref(false) }),
    useWorkspaceViews: () => ({ activePanelRoot: vue.ref('/repo') }),
    useSessionToasts: () => ({ archiveSessionWithToast: session.archive }),
    useWorkspaceBoot: () => ({ initialized: vue.ref(true) }),
  };
});

import { sessionShellStore, warningsStore } from '../../src/renderer/client/stores';
import { registerTerminalInstance, releaseTerminalInstance } from '../../src/renderer/composables/terminalInstances';
import { useAppActions } from '../../src/renderer/composables/useAppActions';
import { useAppMenu } from '../../src/renderer/composables/useAppMenu';
import { useAppShortcuts } from '../../src/renderer/composables/useAppShortcuts';
import { useScreenshotCapture } from '../../src/renderer/composables/useScreenshotCapture';

let app: App | undefined;

function mountHook<T>(setup: () => T): T {
  let result!: T;
  app = createApp(defineComponent({ setup() { result = setup(); return () => h('div'); } }));
  app.mount(document.createElement('div'));
  return result;
}

function unmount(): void {
  app?.unmount();
  app = undefined;
}

function mountActions() {
  const state = { overlay: false, settings: false, search: false };
  const bridge = { hideWindow: vi.fn(), captureScreenshot: vi.fn(), menu: undefined as unknown as (id: string) => void, offMenu: vi.fn(), track: vi.fn() };
  vi.stubGlobal('kimiDesktop', {
    hideWindow: bridge.hideWindow,
    captureScreenshot: bridge.captureScreenshot,
    onMenuAction: (cb: (id: string) => void) => { bridge.menu = cb; return bridge.offMenu; },
    track: bridge.track,
  });
  const panel = {
    panelAllowed: ref(true),
    panelVisible: ref(false),
    activeTab: ref(undefined),
    activeTabId: ref<string | null>(null),
    closeTab: vi.fn(),
    cycleTab: vi.fn(() => false),
    hidePanel: vi.fn(),
    openDiffDetail: vi.fn(),
    openFilesPanel: vi.fn(),
  };
  const terminal = { available: true, open: ref(false), tabs: ref([]), activeTabId: ref(null), toggle: vi.fn(), activateTab: vi.fn() };
  const sidebar = { toggleSearch: vi.fn(), setStatusTab: vi.fn(), selectSibling: vi.fn() };
  const view = {
    toggleSettings: vi.fn(),
    toggleSidebar: vi.fn(),
    toggleRightPanel: vi.fn(),
    toggleSideChat: vi.fn(),
    createSession: vi.fn(),
    openFolder: vi.fn(),
    openInDefaultApp: vi.fn(async () => {}),
    openTerminalTab: vi.fn(),
    captureScreenshot: vi.fn(async () => {}),
  };
  const browserShortcut = vi.fn(async () => true);
  const openGlobalFeedback = vi.fn();
  const selectConversationRegion = vi.fn();
  const overlayOpen = () => state.overlay;
  const settingsOpen = () => state.settings;
  const { navigateHistory } = mountHook(() => {
    const { runAction, closeActivePanelTab } = useAppActions({ ...view, terminal: terminal as never, panel: () => panel as never, sidebar: () => sidebar, panelTabs: () => null, overlayOpen });
    useAppMenu({ runAction, closeActivePanelTab, overlayOpen, settingsOpen, browserShortcut, selectConversationRegion, openGlobalFeedback });
    return useAppShortcuts({ runAction, overlayOpen, settingsOpen, searchOpen: () => state.search, terminalAvailable: () => terminal.available });
  });
  const press = (key: string, code: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, code, ctrlKey: true, bubbles: true, cancelable: true, ...init });
    document.body.dispatchEvent(event);
    return event;
  };
  return { state, bridge, panel, terminal, sidebar, view, browserShortcut, openGlobalFeedback, selectConversationRegion, navigateHistory, press };
}

beforeEach(() => {
  setActivePinia(createPinia());
  sessionShellStore().mainView = 'chat';
  session.activeId.value = 's1';
  session.sessions.value = [{ id: 's1' }, { id: 's2' }];
  session.archive.mockClear();
});

afterEach(() => {
  unmount();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('keyboard shortcuts', () => {
  it('runs the bound action once and leaves repeats, text composition and handled keys alone', () => {
    const { view, press } = mountActions();
    expect(press('n', 'KeyN').defaultPrevented).toBe(true);
    expect(view.createSession).toHaveBeenCalledTimes(1);
    press('n', 'KeyN', { repeat: true });
    press('n', 'KeyN', { isComposing: true });
    const handled = new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', ctrlKey: true, cancelable: true });
    handled.preventDefault();
    window.dispatchEvent(handled);
    expect(view.createSession).toHaveBeenCalledTimes(1);
  });

  it('keeps the bottom terminal closed from the shortcut and the menu while panels are unavailable', () => {
    const { panel, terminal, bridge, press } = mountActions();
    press('`', 'Backquote');
    expect(terminal.toggle).toHaveBeenCalledTimes(1);

    panel.panelAllowed.value = false;
    press('`', 'Backquote');
    bridge.menu('toggle-terminal');
    expect(terminal.toggle).toHaveBeenCalledTimes(1);
  });

  it('lets an open dialog block everything but the shortcut that closes it', () => {
    const { state, view, sidebar, bridge, press } = mountActions();
    state.overlay = true;
    press('n', 'KeyN');
    press(',', 'Comma');
    press('k', 'KeyK');
    expect(view.createSession).not.toHaveBeenCalled();
    expect(view.toggleSettings).not.toHaveBeenCalled();
    expect(sidebar.toggleSearch).not.toHaveBeenCalled();
    state.settings = true;
    state.search = true;
    press(',', 'Comma');
    press('k', 'KeyK');
    expect(view.toggleSettings).toHaveBeenCalledTimes(1);
    expect(sidebar.toggleSearch).toHaveBeenCalledTimes(1);
    press('w', 'KeyW');
    expect(bridge.hideWindow).toHaveBeenCalledTimes(1);
  });

  it('ignores session shortcuts when no session is open', () => {
    const { press } = mountActions();
    press('a', 'KeyA', { altKey: true });
    expect(session.archive).toHaveBeenCalledWith('s1');
    session.activeId.value = '';
    expect(press('a', 'KeyA', { altKey: true }).defaultPrevented).toBe(false);
    expect(session.archive).toHaveBeenCalledTimes(1);
  });
});

describe('closing the current view', () => {
  it('closes the panel tab first, then the session, then hides the window', () => {
    const { panel, view, bridge, press } = mountActions();
    panel.panelVisible.value = true;
    panel.activeTabId.value = 'tab-1';
    press('w', 'KeyW');
    expect(panel.closeTab).toHaveBeenCalledWith('tab-1');
    expect(view.createSession).not.toHaveBeenCalled();
    panel.panelVisible.value = false;
    press('w', 'KeyW');
    expect(view.createSession).toHaveBeenCalledTimes(1);
    expect(bridge.hideWindow).not.toHaveBeenCalled();
    session.activeId.value = '';
    press('w', 'KeyW');
    expect(bridge.hideWindow).toHaveBeenCalledTimes(1);
  });
});

describe('back and forward', () => {
  it('follows the buttons and the side mouse buttons, unless a dialog is open', () => {
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    const forward = vi.spyOn(window.history, 'forward').mockImplementation(() => {});
    const { state, navigateHistory } = mountActions();
    navigateHistory('back');
    window.dispatchEvent(new MouseEvent('mouseup', { button: 3 }));
    window.dispatchEvent(new MouseEvent('mouseup', { button: 4 }));
    window.dispatchEvent(new MouseEvent('mouseup', { button: 0 }));
    expect(back).toHaveBeenCalledTimes(2);
    expect(forward).toHaveBeenCalledTimes(1);
    state.overlay = true;
    navigateHistory('back');
    window.dispatchEvent(new MouseEvent('mouseup', { button: 4 }));
    expect(back).toHaveBeenCalledTimes(2);
    expect(forward).toHaveBeenCalledTimes(1);
  });
});

describe('the application menu', () => {
  it('runs menu entries, sends browser entries to the page and opens feedback', async () => {
    const { bridge, view, terminal, browserShortcut, openGlobalFeedback } = mountActions();
    bridge.menu('open-folder');
    bridge.menu('toggle-terminal');
    bridge.menu('browser-reload');
    bridge.menu('open-feedback');
    bridge.menu('unknown-entry');
    expect(view.openFolder).toHaveBeenCalledTimes(1);
    expect(terminal.toggle).toHaveBeenCalledWith('/repo');
    expect(browserShortcut).toHaveBeenCalledWith('reload');
    expect(openGlobalFeedback).toHaveBeenCalledWith('menu');
    expect(bridge.track).toHaveBeenCalledWith('action_invoked', { action: 'open-feedback', source: 'menu' });
  });

  it('keeps menu entries from acting behind a dialog, except closing settings', () => {
    const { bridge, state, view, openGlobalFeedback } = mountActions();
    state.overlay = true;
    bridge.menu('new-chat');
    bridge.menu('open-feedback');
    bridge.menu('open-settings');
    expect(view.createSession).not.toHaveBeenCalled();
    expect(openGlobalFeedback).not.toHaveBeenCalled();
    expect(view.toggleSettings).not.toHaveBeenCalled();
    state.settings = true;
    bridge.menu('open-settings');
    expect(view.toggleSettings).toHaveBeenCalledTimes(1);
  });

  it('selects all of the terminal, the text field or the conversation, whichever has the focus', () => {
    const { bridge, selectConversationRegion } = mountActions();
    document.body.innerHTML = '<div class="terminal-host"><div class="xterm"><textarea></textarea></div></div><input value="draft name" /><textarea class="note">first line\nsecond line</textarea>';
    const terminalInput = document.querySelector('textarea')!;
    terminalInput.value = 'ls';
    terminalInput.setSelectionRange(0, 0);
    const term = { element: document.querySelector('.xterm'), selectAll: vi.fn() };
    const owner = Symbol('test');
    registerTerminalInstance('pty-1', { term: term as never, fit: {} as never }, owner);

    terminalInput.focus();
    bridge.menu('select-all');
    expect(term.selectAll).toHaveBeenCalledTimes(1);
    expect(terminalInput.selectionEnd).toBe(0);

    for (const field of [document.querySelector('input')!, document.querySelector<HTMLTextAreaElement>('.note')!]) {
      field.focus();
      bridge.menu('select-all');
      expect(field.value.slice(field.selectionStart!, field.selectionEnd!)).toBe(field.value);
    }
    expect(selectConversationRegion).not.toHaveBeenCalled();

    (document.activeElement as HTMLElement).blur();
    bridge.menu('select-all');
    expect(selectConversationRegion).toHaveBeenCalledTimes(1);
    expect(term.selectAll).toHaveBeenCalledTimes(1);
    releaseTerminalInstance('pty-1', owner);
  });

  it('stops listening to keys and the menu when the window content goes away', () => {
    const { bridge, view, press } = mountActions();
    unmount();
    press('n', 'KeyN');
    expect(view.createSession).not.toHaveBeenCalled();
    expect(bridge.offMenu).toHaveBeenCalledTimes(1);
  });
});

describe('screenshots', () => {
  const shot = (captureId: string) => ({ status: 'ok', pngBytes: new Uint8Array([1, 2]), comment: ' look here ', captureId });

  function mountScreenshots() {
    const ready = ref(true);
    const composer = { hasInsertableComposer: () => ready.value, insertScreenshotAnnotation: vi.fn((_file: File, _comment: string) => true), focusComposer: vi.fn() };
    const handlers = {} as { hotkey: () => void; result: (result: unknown) => void };
    const captureScreenshot = vi.fn();
    vi.stubGlobal('kimiDesktop', {
      captureScreenshot,
      onScreenshotHotkey: (cb: () => void) => { handlers.hotkey = cb; return () => {}; },
      onScreenshotHotkeyResult: (cb: (result: unknown) => void) => { handlers.result = cb; return () => {}; },
    });
    const hook = mountHook(() => useScreenshotCapture({ composer: () => composer, t: key => key }));
    return { ready, composer, handlers, bridge: { captureScreenshot }, hook };
  }

  it('adds the screenshot and its comment to the message box, one capture at a time', async () => {
    const { bridge, composer, hook } = mountScreenshots();
    let finish!: (result: unknown) => void;
    bridge.captureScreenshot.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const first = hook.captureScreenshot();
    await hook.captureScreenshot();
    expect(bridge.captureScreenshot).toHaveBeenCalledTimes(1);
    finish(shot('c1'));
    await first;
    expect(composer.insertScreenshotAnnotation).toHaveBeenCalledWith(expect.any(File), 'look here');
    expect(composer.focusComposer).toHaveBeenCalledTimes(1);
  });

  it('holds a hotkey screenshot for the session it was taken in', async () => {
    const { composer, handlers } = mountScreenshots();
    handlers.hotkey();
    session.activeId.value = 's2';
    await nextTick();
    handlers.result(shot('c2'));
    expect(composer.insertScreenshotAnnotation).not.toHaveBeenCalled();
    session.activeId.value = 's1';
    await nextTick();
    expect(composer.insertScreenshotAnnotation).toHaveBeenCalledExactlyOnceWith(expect.any(File), 'look here');
    handlers.result(shot('c3'));
    expect(composer.insertScreenshotAnnotation).toHaveBeenCalledTimes(1);
  });

  it('warns when the capture fails or its session is gone', async () => {
    const { bridge, handlers, hook } = mountScreenshots();
    const warn = vi.spyOn(warningsStore(), 'pushWarning');
    bridge.captureScreenshot.mockResolvedValueOnce({ status: 'error', reason: 'boom' });
    await hook.captureScreenshot();
    expect(warn).toHaveBeenLastCalledWith({ severity: 'warning', title: 'composer.screenshotFailed' });
    handlers.hotkey();
    session.activeId.value = 's2';
    await nextTick();
    handlers.result(shot('c4'));
    session.sessions.value = [{ id: 's2' }];
    await nextTick();
    expect(warn).toHaveBeenLastCalledWith({ severity: 'warning', title: 'composer.screenshotSessionGone' });
  });

  it('drops a late screenshot immediately when its session disappeared during capture and keeps draft captures', async () => {
    const { ready, composer, handlers } = mountScreenshots();
    const warn = vi.spyOn(warningsStore(), 'pushWarning');
    handlers.hotkey();
    session.activeId.value = 's2';
    session.sessions.value = [{ id: 's2' }];
    await nextTick();
    handlers.result(shot('c5'));
    expect(warn).toHaveBeenCalledExactlyOnceWith({ severity: 'warning', title: 'composer.screenshotSessionGone' });
    expect(composer.insertScreenshotAnnotation).not.toHaveBeenCalled();

    session.sessions.value = [{ id: 's1' }, { id: 's2' }];
    session.activeId.value = 's1';
    await nextTick();
    expect(composer.insertScreenshotAnnotation).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);

    session.activeId.value = '';
    ready.value = false;
    await nextTick();
    handlers.hotkey();
    handlers.result(shot('c6'));
    expect(warn).toHaveBeenCalledTimes(1);
    ready.value = true;
    await nextTick();
    expect(composer.insertScreenshotAnnotation).toHaveBeenCalledExactlyOnceWith(expect.any(File), 'look here');
  });
});
