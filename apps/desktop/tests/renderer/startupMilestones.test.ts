import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick, ref } from 'vue';

const markRendererRunning = vi.hoisted(() => vi.fn());
vi.mock('../../src/renderer/debug/rendererErrors', () => ({ markRendererRunning }));

import appSource from '../../src/renderer/App.vue?raw';
import { reportStartupMilestone, watchStartupMilestones } from '../../src/renderer/lib/startupMilestones';

const report = vi.fn();

beforeEach(() => {
  report.mockClear();
  markRendererRunning.mockClear();
  vi.stubGlobal('window', { kimiDesktop: { reportStartupMilestone: report } });
});

describe('watchStartupMilestones', () => {
  it('reports each boot stage until the client is ready, then ui-ready exactly once', async () => {
    const initialized = ref(false);
    const bootStage = ref('auth');
    watchStartupMilestones(initialized, bootStage);

    bootStage.value = 'server';
    await nextTick();
    bootStage.value = 'sessions';
    await nextTick();
    initialized.value = true;
    await nextTick();
    bootStage.value = 'session';
    initialized.value = false;
    await nextTick();
    initialized.value = true;
    await nextTick();

    expect(report.mock.calls).toEqual([
      ['boot-stage', 'auth'],
      ['boot-stage', 'server'],
      ['boot-stage', 'sessions'],
      ['ui-ready', undefined],
    ]);
    expect(markRendererRunning).toHaveBeenCalledOnce();
  });

  it('reports ui-ready immediately when the client is already initialized', () => {
    watchStartupMilestones(ref(true), ref('session'));
    expect(report.mock.calls).toEqual([['ui-ready', undefined]]);
  });
});

describe('visible and usable milestones', () => {
  it('reports ui-visible once the splash is gone and ui-usable once the composer is no longer blocked', async () => {
    const blocked = ref(true);
    const milestones = watchStartupMilestones(ref(true), ref('session'), blocked);
    report.mockClear();

    blocked.value = false;
    await nextTick();
    blocked.value = true;
    await nextTick();
    expect(report).not.toHaveBeenCalled();

    milestones.markSplashGone();
    milestones.markSplashGone();
    expect(report.mock.calls).toEqual([['ui-visible', undefined]]);

    blocked.value = false;
    await nextTick();
    blocked.value = true;
    await nextTick();
    blocked.value = false;
    await nextTick();
    expect(report.mock.calls).toEqual([['ui-visible', undefined], ['ui-usable', undefined]]);
  });

  it('reports ui-usable with ui-visible when nothing blocks the composer', () => {
    const milestones = watchStartupMilestones(ref(true), ref('session'), ref(false));
    report.mockClear();
    milestones.markSplashGone();
    expect(report.mock.calls).toEqual([['ui-visible', undefined], ['ui-usable', undefined]]);
  });

  it('waits for the frame to be painted before reporting', () => {
    const frames: Array<() => void> = [];
    const timers: Array<() => void> = [];
    vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run));
    vi.stubGlobal('setTimeout', (run: () => void) => timers.push(run));
    vi.stubGlobal('document', { visibilityState: 'visible' });
    try {
      const milestones = watchStartupMilestones(ref(true), ref('session'), ref(false));
      report.mockClear();
      milestones.markSplashGone();
      expect(report).not.toHaveBeenCalled();
      for (const run of frames.splice(0)) run();
      expect(report).not.toHaveBeenCalled();
      for (const run of timers.splice(0)) run();
      expect(report.mock.calls).toEqual([['ui-visible', undefined], ['ui-usable', undefined]]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('startup splash in App.vue', () => {
  it('is removed in one step when boot finishes, and reports itself gone as it unmounts', () => {
    const splash = /<GlobalLoading\b[^>]*\/>/.exec(appSource)?.[0];

    expect(splash).toContain('v-if="!initialized"');
    expect(splash).toContain('@vue:unmounted="startupMilestones.markSplashGone"');
    expect(appSource).not.toMatch(/<Transition\b[^>]*>\s*<GlobalLoading\b/);
    expect(appSource).not.toContain('gload-fade');
  });
});

describe('reportStartupMilestone', () => {
  it('is a no-op without the desktop bridge and never throws', () => {
    vi.stubGlobal('window', {});
    expect(() => reportStartupMilestone('ui-mounted')).not.toThrow();
    vi.stubGlobal('window', { kimiDesktop: { reportStartupMilestone: () => { throw new Error('bridge gone'); } } });
    expect(() => reportStartupMilestone('ui-mounted')).not.toThrow();
  });
});
