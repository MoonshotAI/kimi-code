// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import { usePanelTabs } from '@moonshot-ai/app-client/composables';
import { initClientApi } from '@moonshot-ai/app-client/client';
import { createFakeKimiWebApi, showOnlyWorkspace } from '@moonshot-ai/app-client/testing';

import { panelDock, useLayoutMotion } from '../../src/renderer/composables/useLayoutMotion';

function createClient() {
  return {
    turns: ref([]),
    activeAppTasks: ref([]),
    activeSessionId: ref<string | null>('session-a'),
    auxiliaryConversations: { getEntry: () => undefined, activate: vi.fn(), deactivate: vi.fn(), loadOlder: vi.fn() },
    loadGitStatus: vi.fn(async () => {}),
    loadFileDiff: vi.fn(async () => {}),
    clearFileDiff: vi.fn(),
    getDraftPromotion: () => null,
    sideChatTargetsOfSession: () => [],
    closeSideChat: vi.fn(),
  };
}

function setup() {
  initClientApi(createFakeKimiWebApi());
  showOnlyWorkspace('workspace-1');
  const scope = effectScope();
  const client = createClient();
  const mobile = ref(false);
  const sidebarCollapsed = ref(false);
  const terminalContext = ref('session-a');
  const terminalOpen = ref(false);
  const elements = {
    sidebar: document.createElement('aside'),
    panel: document.createElement('aside'),
    terminal: document.createElement('section'),
  };
  const { panel, motion } = scope.run(() => {
    const panel = usePanelTabs({ client: client as never, sideWidth: ref(240), t: (key: string) => key });
    const motion = useLayoutMotion({
      mobile,
      sidebarCollapsed,
      panelVisible: panel.panelVisible,
      panelExpanded: panel.panelExpanded,
      panelMotion: panel.panelMotion,
      terminalContext,
      terminalOpen,
      sidebarElement: () => elements.sidebar,
      panelElement: () => elements.panel,
      terminalElement: () => elements.terminal,
    });
    return { panel, motion };
  })!;
  return { scope, client, mobile, sidebarCollapsed, terminalContext, terminalOpen, elements, panel, motion };
}

function transitionEnd(target: Element, propertyName: string): TransitionEvent {
  const event = new Event('transitionend') as TransitionEvent;
  Object.defineProperty(event, 'target', { value: target });
  Object.defineProperty(event, 'propertyName', { value: propertyName });
  return event;
}

let test: ReturnType<typeof setup>;

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
  vi.stubGlobal('getComputedStyle', () => ({ transitionDuration: '0.26s' }));
  test = setup();
});

afterEach(() => {
  test.scope.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('layout motion', () => {
  it('classifies the right panel into hidden, docked and expanded', () => {
    expect(panelDock(false, true)).toBe('hidden');
    expect(panelDock(true, false)).toBe('docked');
    expect(panelDock(true, true)).toBe('expanded');
  });

  it('slides a sidebar toggle until its width transition ends', async () => {
    test.sidebarCollapsed.value = true;
    await nextTick();
    expect(test.motion.layoutMoving.value).toBe(true);
    await nextTick();
    test.motion.onTransitionEnd(transitionEnd(test.elements.panel, 'width'));
    expect(test.motion.layoutMoving.value).toBe(true);
    test.motion.onTransitionEnd(transitionEnd(test.elements.sidebar, 'width'));
    expect(test.motion.layoutMoving.value).toBe(false);
  });

  it('slides the right panel when it is opened or closed within the session', async () => {
    test.panel.openDiffDetail();
    await nextTick();
    expect(test.motion.layoutMoving.value).toBe(true);
    await nextTick();
    test.motion.onTransitionEnd(transitionEnd(test.elements.panel, 'width'));
    expect(test.motion.layoutMoving.value).toBe(false);

    test.panel.hidePanel();
    await nextTick();
    expect(test.motion.layoutMoving.value).toBe(true);
    await vi.advanceTimersByTimeAsync(320);
    expect(test.motion.layoutMoving.value).toBe(false);
  });

  it('reports the layout settled only once the right panel finishes sliding open', async () => {
    const tab = test.panel.openTab('diff', {});
    test.panel.hidePanel();
    await nextTick();
    await vi.advanceTimersByTimeAsync(320);
    let settled = false;
    test.panel.activateTab(tab.id);
    await nextTick();
    void test.motion.whenLayoutSettled().then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(100);
    expect(settled).toBe(false);
    test.motion.onTransitionEnd(transitionEnd(test.elements.panel, 'width'));
    await nextTick();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(40);
    expect(settled).toBe(true);
  });

  it('keeps waiting when the fallback deadline passes while the panel transition is still running', async () => {
    let playState: AnimationPlayState = 'running';
    Object.defineProperty(test.elements.panel, 'getAnimations', {
      configurable: true,
      value: () => [{ transitionProperty: 'width', get playState() { return playState; } }],
    });
    let settled = false;
    test.panel.openTab('diff', {});
    await nextTick();
    await nextTick();
    void test.motion.whenLayoutSettled().then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(400);
    expect(settled).toBe(false);
    expect(test.motion.layoutMoving.value).toBe(false);
    playState = 'finished';
    await vi.advanceTimersByTimeAsync(120);
    expect(settled).toBe(true);
  });

  it('waits until the panel size stops changing across frames after the slide ends', async () => {
    let width = 0;
    vi.spyOn(test.elements.panel, 'getBoundingClientRect').mockImplementation(() => ({ x: 0, y: 0, width, height: 600 }) as DOMRect);
    let settled = false;
    test.panel.openTab('diff', {});
    await nextTick();
    await nextTick();
    void test.motion.whenLayoutSettled().then(() => { settled = true; });
    test.motion.onTransitionEnd(transitionEnd(test.elements.panel, 'width'));
    expect(test.motion.layoutMoving.value).toBe(false);
    await nextTick();
    width = 410;
    await vi.advanceTimersByTimeAsync(20);
    expect(settled).toBe(false);
    width = 585;
    await vi.advanceTimersByTimeAsync(20);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    expect(settled).toBe(true);
  });

  it('reports the layout settled without waiting for a slide when nothing is moving', async () => {
    let settled = false;
    const pending = test.motion.whenLayoutSettled().then(() => { settled = true; });
    await nextTick();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(40);
    await pending;
    expect(settled).toBe(true);
  });

  it('reports the layout settled when a session switch cuts the slide short', async () => {
    test.panel.openDiffDetail();
    await nextTick();
    const settled = test.motion.whenLayoutSettled();
    test.client.activeSessionId.value = 'session-b';
    await nextTick();
    await vi.advanceTimersByTimeAsync(40);
    await expect(settled).resolves.toBeUndefined();
  });

  it('snaps the right panel into each session’s layout when switching sessions and back', async () => {
    test.panel.openDiffDetail();
    await nextTick();
    await vi.advanceTimersByTimeAsync(320);

    test.client.activeSessionId.value = 'session-b';
    await nextTick();
    expect(test.panel.panelVisible.value).toBe(false);
    expect(test.motion.layoutMoving.value).toBe(false);

    test.client.activeSessionId.value = 'session-a';
    await nextTick();
    expect(test.panel.panelVisible.value).toBe(true);
    expect(test.motion.layoutMoving.value).toBe(false);
  });

  it('snaps the right panel when switching between two project drafts', async () => {
    test.client.activeSessionId.value = '';
    await nextTick();
    test.panel.openFilesPanel();
    await nextTick();
    await vi.advanceTimersByTimeAsync(320);

    showOnlyWorkspace('workspace-2');
    await nextTick();
    expect(test.panel.panelVisible.value).toBe(false);
    expect(test.motion.layoutMoving.value).toBe(false);

    showOnlyWorkspace('workspace-1');
    await nextTick();
    expect(test.panel.panelVisible.value).toBe(true);
    expect(test.motion.layoutMoving.value).toBe(false);
  });

  it('cuts an in-flight slide short when the session switches mid-way', async () => {
    test.panel.openDiffDetail();
    await nextTick();
    expect(test.motion.layoutMoving.value).toBe(true);
    test.client.activeSessionId.value = 'session-b';
    await nextTick();
    expect(test.motion.layoutMoving.value).toBe(false);
    await vi.advanceTimersByTimeAsync(320);
    expect(test.motion.layoutMoving.value).toBe(false);
  });

  it('snaps panels revealed on the caller’s behalf without motion', async () => {
    const tab = test.panel.openTab('diff', {});
    test.panel.hidePanel();
    await nextTick();
    await vi.advanceTimersByTimeAsync(320);
    test.panel.withoutMotion(() => test.panel.activateTab(tab.id));
    await nextTick();
    expect(test.panel.panelVisible.value).toBe(true);
    expect(test.motion.layoutMoving.value).toBe(false);
  });

  it('never slides into, out of or within the expanded panel', async () => {
    test.panel.openDiffDetail();
    await nextTick();
    await vi.advanceTimersByTimeAsync(320);
    test.panel.toggleExpanded();
    await nextTick();
    expect(test.motion.layoutMoving.value).toBe(false);
    test.panel.toggleExpanded();
    await nextTick();
    expect(test.motion.layoutMoving.value).toBe(false);
    test.panel.toggleExpanded();
    await nextTick();
    test.panel.hidePanel();
    await nextTick();
    expect(test.motion.layoutMoving.value).toBe(false);
  });

  it('never animates the layout on mobile', async () => {
    test.mobile.value = true;
    test.panel.openDiffDetail();
    await nextTick();
    expect(test.motion.layoutMoving.value).toBe(false);
    test.terminalOpen.value = true;
    await nextTick();
    expect(test.motion.terminalMoving.value).toBe(false);
  });

  it('slides the terminal when toggled in place and snaps it when the context changes', async () => {
    test.terminalOpen.value = true;
    await nextTick();
    expect(test.motion.terminalMoving.value).toBe(true);
    await nextTick();
    test.motion.onTransitionEnd(transitionEnd(test.elements.terminal, 'height'));
    expect(test.motion.terminalMoving.value).toBe(false);

    test.terminalContext.value = 'session-b';
    test.terminalOpen.value = false;
    await nextTick();
    expect(test.motion.terminalMoving.value).toBe(false);

    test.terminalOpen.value = true;
    await nextTick();
    expect(test.motion.terminalMoving.value).toBe(true);
    test.terminalContext.value = 'session-a';
    await nextTick();
    expect(test.motion.terminalMoving.value).toBe(false);
  });
});
