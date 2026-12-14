import { nextTick, watch, type Ref } from 'vue';
import { useLayoutTransition, type LayoutMotion } from '@moonshot-ai/app-client/composables';

export type PanelDock = 'hidden' | 'docked' | 'expanded';

const SETTLE_FRAME_TIMEOUT_MS = 50;
const MAX_SETTLE_FRAMES = 60;

export function panelDock(visible: boolean, expanded: boolean): PanelDock {
  if (!visible) return 'hidden';
  return expanded ? 'expanded' : 'docked';
}

function hasRunningTransition(element: Element): boolean {
  if (typeof element.getAnimations !== 'function') return false;
  return element.getAnimations({ subtree: true }).some(
    (animation) => 'transitionProperty' in animation && (animation.playState === 'running' || animation.pending === true),
  );
}

function sameRoundedRect(a: DOMRect, b: DOMRect): boolean {
  return Math.round(a.x) === Math.round(b.x) &&
    Math.round(a.y) === Math.round(b.y) &&
    Math.round(a.width) === Math.round(b.width) &&
    Math.round(a.height) === Math.round(b.height);
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
      resolve();
    };
    const timer = setTimeout(done, SETTLE_FRAME_TIMEOUT_MS);
    const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(done) : 0;
  });
}

export function useLayoutMotion(input: {
  mobile: Readonly<Ref<boolean>>;
  sidebarCollapsed: Readonly<Ref<boolean>>;
  panelVisible: Readonly<Ref<boolean>>;
  panelExpanded: Readonly<Ref<boolean>>;
  panelMotion: Readonly<Ref<LayoutMotion>>;
  terminalContext: Readonly<Ref<string>>;
  terminalOpen: Readonly<Ref<boolean>>;
  sidebarElement: () => Element | null | undefined;
  panelElement: () => Element | null | undefined;
  terminalElement: () => Element | null | undefined;
}) {
  const horizontal = useLayoutTransition();
  const vertical = useLayoutTransition();

  watch(
    () => [input.sidebarCollapsed.value, panelDock(input.panelVisible.value, input.panelExpanded.value)] as const,
    ([collapsed, dock], [wasCollapsed, wasDock]) => {
      if (input.mobile.value) {
        horizontal.finish();
      } else if (dock !== wasDock) {
        const slides = dock !== 'expanded' && wasDock !== 'expanded';
        if (slides && input.panelMotion.value === 'animate') void horizontal.start(input.panelElement, 'width');
        else horizontal.finish();
      } else if (collapsed !== wasCollapsed) {
        void horizontal.start(input.sidebarElement, 'width');
      }
    },
  );

  watch(
    () => [input.terminalContext.value, input.terminalOpen.value] as const,
    ([context, open], [wasContext, wasOpen]) => {
      if (!input.mobile.value && context === wasContext && open !== wasOpen) void vertical.start(input.terminalElement, 'height');
      else vertical.finish();
    },
  );

  function onTransitionEnd(event: TransitionEvent): void {
    horizontal.onTransitionEnd(event);
    vertical.onTransitionEnd(event);
  }

  async function whenLayoutSettled(): Promise<void> {
    let previous: { element: Element; rect: DOMRect } | undefined;
    for (let frame = 0; frame < MAX_SETTLE_FRAMES; frame += 1) {
      if (horizontal.moving.value) {
        await new Promise<void>((resolve) => {
          const stop = watch(horizontal.moving, (moving) => {
            if (moving) return;
            stop();
            resolve();
          }, { flush: 'sync' });
        });
        previous = undefined;
      }
      await nextTick();
      await nextFrame();
      if (horizontal.moving.value) {
        previous = undefined;
        continue;
      }
      const element = input.panelElement();
      if (!element) return;
      if (hasRunningTransition(element)) {
        previous = undefined;
        continue;
      }
      const rect = element.getBoundingClientRect();
      if (previous?.element === element && sameRoundedRect(previous.rect, rect)) return;
      previous = { element, rect };
    }
  }

  return { layoutMoving: horizontal.moving, terminalMoving: vertical.moving, onTransitionEnd, whenLayoutSettled };
}
