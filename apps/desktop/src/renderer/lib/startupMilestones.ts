import { watch, type Ref } from 'vue';

import { markRendererRunning } from '../debug/rendererErrors';

export type StartupMilestone = 'ui-mounted' | 'ui-ready' | 'ui-visible' | 'ui-usable' | 'session-visible' | 'boot-stage';

interface StartupMilestoneBridge {
  reportStartupMilestone?: (milestone: StartupMilestone, stage?: string) => void;
}

export function reportStartupMilestone(milestone: StartupMilestone, stage?: string): void {
  try {
    (window as { kimiDesktop?: StartupMilestoneBridge }).kimiDesktop?.reportStartupMilestone?.(milestone, stage);
  } catch {
    return;
  }
}

function afterNextPaint(task: () => void): void {
  if (typeof requestAnimationFrame !== 'function' || typeof document === 'undefined' || document.visibilityState === 'hidden') {
    task();
    return;
  }
  requestAnimationFrame(() => setTimeout(task, 0));
}

export function watchStartupMilestones(
  initialized: Readonly<Ref<boolean>>,
  bootStage: Readonly<Ref<string>>,
  composerBlocked?: Readonly<Ref<boolean>>,
): { markSplashGone: () => void } {
  let ready = false;
  let splashGone = false;
  let usable = false;
  watch(
    bootStage,
    (stage) => {
      if (!ready && !initialized.value) reportStartupMilestone('boot-stage', stage);
    },
    { immediate: true },
  );
  watch(
    initialized,
    (value) => {
      if (ready || !value) return;
      ready = true;
      reportStartupMilestone('ui-ready');
      markRendererRunning();
    },
    { immediate: true },
  );

  function reportUsable(): void {
    if (usable || !splashGone || composerBlocked?.value === true) return;
    usable = true;
    afterNextPaint(() => reportStartupMilestone('ui-usable'));
  }

  if (composerBlocked !== undefined) watch(composerBlocked, reportUsable);

  return {
    markSplashGone: () => {
      if (splashGone) return;
      splashGone = true;
      afterNextPaint(() => reportStartupMilestone('ui-visible'));
      reportUsable();
    },
  };
}
