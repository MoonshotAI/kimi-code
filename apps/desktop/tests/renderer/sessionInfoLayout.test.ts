// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { computed, effectScope, nextTick, ref } from 'vue';

import { sessionInfoModeForWidth, sessionInfoPanelVisible, useSessionInfoLayout, useSessionInfoMotion } from '../../src/renderer/composables/useSessionInfoLayout';

beforeEach(() => {
  localStorage.clear();
});

function setupLayout(initial: { width?: number; rightPanelOpen?: boolean } = {}) {
  const conversationWidth = ref(initial.width ?? 1200);
  const activeSessionId = ref<string | undefined>('s1');
  const rightPanelOpen = ref(initial.rightPanelOpen ?? false);
  const eligible = ref(true);
  const scope = effectScope();
  const layout = scope.run(() => useSessionInfoLayout({ conversationWidth, activeSessionId, rightPanelOpen, eligible }))!;
  return { scope, layout, conversationWidth, activeSessionId, rightPanelOpen, eligible };
}

describe('session info layout rules', () => {
  it('uses a stable 960px threshold and independent visibility inputs', () => {
    expect(sessionInfoModeForWidth(960)).toBe('sidebar');
    expect(sessionInfoModeForWidth(959)).toBe('floating');
    expect(sessionInfoPanelVisible({ enabled: true, eligible: true, activeSessionId: 's1' })).toBe(true);
    expect(sessionInfoPanelVisible({ enabled: true, eligible: true })).toBe(false);
    expect(sessionInfoPanelVisible({ enabled: true, eligible: false, activeSessionId: 's1' })).toBe(false);
    expect(sessionInfoPanelVisible({ enabled: false, eligible: true, activeSessionId: 's1' })).toBe(false);
  });

  it('only expands the floating panel explicitly and preserves the sidebar preference', () => {
    const test = setupLayout();
    const { layout } = test;

    expect(layout.enabled.value).toBe(true);
    expect(layout.visible.value).toBe(true);
    expect(layout.mode.value).toBe('sidebar');
    test.conversationWidth.value = 959;
    expect(layout.mode.value).toBe('floating');
    expect(layout.visible.value).toBe(false);
    layout.toggle();
    expect(layout.visible.value).toBe(true);
    layout.toggle();
    expect(layout.visible.value).toBe(false);
    layout.toggle();
    expect(layout.visible.value).toBe(true);
    test.conversationWidth.value = 960;
    expect(layout.mode.value).toBe('sidebar');
    expect(layout.visible.value).toBe(true);
    test.conversationWidth.value = 959;
    expect(layout.visible.value).toBe(false);
    test.conversationWidth.value = 960;
    expect(layout.visible.value).toBe(true);

    test.rightPanelOpen.value = true;
    expect(layout.visible.value).toBe(false);
    expect(layout.enabled.value).toBe(true);
    layout.toggle();
    expect(layout.visible.value).toBe(true);
    layout.toggle();
    expect(layout.visible.value).toBe(false);
    test.rightPanelOpen.value = false;
    expect(layout.visible.value).toBe(true);
    test.rightPanelOpen.value = true;
    expect(layout.visible.value).toBe(false);
    layout.toggle();
    expect(layout.visible.value).toBe(true);
    test.rightPanelOpen.value = false;
    expect(layout.visible.value).toBe(true);

    layout.toggle();
    expect(layout.enabled.value).toBe(false);
    expect(localStorage.getItem('kimi-web.session-info-panel')).toBe('false');
    expect(layout.visible.value).toBe(false);
    test.activeSessionId.value = undefined;
    expect(layout.visible.value).toBe(false);
    test.scope.stop();
  });

  it('remembers one beside-the-panel choice for every session and across restarts', () => {
    const test = setupLayout();
    test.rightPanelOpen.value = true;
    expect(test.layout.visible.value).toBe(false);
    test.layout.toggle();
    expect(localStorage.getItem('kimi-web.session-info-beside-panel')).toBe('true');
    test.rightPanelOpen.value = false;
    test.rightPanelOpen.value = true;
    expect(test.layout.visible.value).toBe(true);
    test.activeSessionId.value = 's2';
    expect(test.layout.visible.value).toBe(true);
    test.scope.stop();

    const restarted = setupLayout({ rightPanelOpen: true });
    expect(restarted.layout.visible.value).toBe(true);
    restarted.layout.toggle();
    expect(restarted.layout.visible.value).toBe(false);
    expect(localStorage.getItem('kimi-web.session-info-beside-panel')).toBe('false');
    restarted.rightPanelOpen.value = false;
    expect(restarted.layout.visible.value).toBe(true);
    restarted.scope.stop();
  });

  it('keeps a hidden sidebar preference after temporarily opening the floating panel', () => {
    localStorage.setItem('kimi-web.session-info-panel', 'false');
    const test = setupLayout();
    const { layout } = test;

    expect(layout.visible.value).toBe(false);
    test.conversationWidth.value = 959;
    layout.toggle();
    expect(layout.visible.value).toBe(true);
    expect(layout.enabled.value).toBe(false);
    expect(localStorage.getItem('kimi-web.session-info-panel')).toBe('false');
    layout.toggle();
    expect(layout.visible.value).toBe(false);
    test.conversationWidth.value = 960;
    expect(layout.mode.value).toBe('sidebar');
    expect(layout.visible.value).toBe(false);
    expect(layout.enabled.value).toBe(false);
    expect(localStorage.getItem('kimi-web.session-info-panel')).toBe('false');
    test.scope.stop();
  });

  it('keeps the floating panel open across sessions and closes it when the right panel or the mode changes', () => {
    const test = setupLayout({ width: 900 });
    test.layout.toggle();
    expect(test.layout.visible.value).toBe(true);
    test.activeSessionId.value = 's2';
    expect(test.layout.visible.value).toBe(true);
    test.activeSessionId.value = 's1';
    expect(test.layout.visible.value).toBe(true);

    test.rightPanelOpen.value = true;
    expect(test.layout.visible.value).toBe(false);
    test.layout.toggle();
    expect(test.layout.visible.value).toBe(true);
    test.rightPanelOpen.value = false;
    expect(test.layout.visible.value).toBe(false);

    test.layout.toggle();
    test.conversationWidth.value = 1200;
    test.conversationWidth.value = 900;
    expect(test.layout.visible.value).toBe(false);
    test.scope.stop();
  });

  it('takes its mode from the settled conversation width the moment the right panel moves', () => {
    const test = setupLayout({ width: 700, rightPanelOpen: true });
    expect(test.layout.mode.value).toBe('floating');
    expect(test.layout.visible.value).toBe(false);
    test.rightPanelOpen.value = false;
    test.conversationWidth.value = 1200;
    expect(test.layout.mode.value).toBe('sidebar');
    expect(test.layout.visible.value).toBe(true);
    test.scope.stop();
  });

  it('restores an explicitly hidden preference and allows enabling it for the right panel', () => {
    localStorage.setItem('kimi-web.session-info-panel', 'false');
    const test = setupLayout({ rightPanelOpen: true });
    expect(test.layout.enabled.value).toBe(false);
    expect(test.layout.visible.value).toBe(false);
    test.layout.toggle();
    expect(test.layout.enabled.value).toBe(true);
    expect(test.layout.visible.value).toBe(true);
    expect(localStorage.getItem('kimi-web.session-info-panel')).toBe('true');
    test.scope.stop();
  });
});

describe('session info motion', () => {
  function setupMotion() {
    const shown = ref(true);
    const mode = ref<'sidebar' | 'floating'>('sidebar');
    const activeSessionId = ref<string | undefined>('s1');
    const eligible = ref(true);
    const rightPanelOpen = ref(false);
    const layoutMoving = ref(false);
    const scope = effectScope();
    const animated = scope.run(() => useSessionInfoMotion({
      shown: computed(() => shown.value),
      mode,
      activeSessionId,
      eligible,
      rightPanelOpen,
      layoutMoving,
    }))!;
    return { scope, animated, shown, mode, activeSessionId, eligible, rightPanelOpen, layoutMoving };
  }

  it('animates direct toggles within the same session', async () => {
    const test = setupMotion();
    test.shown.value = false;
    await nextTick();
    expect(test.animated.value).toBe(true);
    test.shown.value = true;
    await nextTick();
    expect(test.animated.value).toBe(true);
    test.scope.stop();
  });

  it('snaps when the session or its eligibility changes', async () => {
    const test = setupMotion();
    test.layoutMoving.value = true;
    test.activeSessionId.value = 's2';
    test.shown.value = false;
    await nextTick();
    expect(test.animated.value).toBe(false);
    test.eligible.value = false;
    test.shown.value = true;
    await nextTick();
    expect(test.animated.value).toBe(false);
    test.scope.stop();
  });

  it('follows the right panel and mode only while the layout itself is moving', async () => {
    const test = setupMotion();
    test.rightPanelOpen.value = true;
    test.shown.value = false;
    await nextTick();
    expect(test.animated.value).toBe(false);

    test.layoutMoving.value = true;
    test.rightPanelOpen.value = false;
    test.shown.value = true;
    await nextTick();
    expect(test.animated.value).toBe(true);

    test.mode.value = 'floating';
    test.shown.value = false;
    await nextTick();
    expect(test.animated.value).toBe(true);

    test.layoutMoving.value = false;
    test.mode.value = 'sidebar';
    test.shown.value = true;
    await nextTick();
    expect(test.animated.value).toBe(false);
    test.scope.stop();
  });
});
