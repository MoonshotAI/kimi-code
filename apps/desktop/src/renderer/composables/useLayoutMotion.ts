import { watch, type Ref } from 'vue';
import { useLayoutTransition, type LayoutMotion } from '@moonshot-ai/app-client/composables';

export type PanelDock = 'hidden' | 'docked' | 'expanded';

export function panelDock(visible: boolean, expanded: boolean): PanelDock {
  if (!visible) return 'hidden';
  return expanded ? 'expanded' : 'docked';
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

  function whenLayoutSettled(): Promise<void> {
    if (!horizontal.moving.value) return Promise.resolve();
    return new Promise((resolve) => {
      const stop = watch(horizontal.moving, (moving) => {
        if (moving) return;
        stop();
        resolve();
      }, { flush: 'sync' });
    });
  }

  return { layoutMoving: horizontal.moving, terminalMoving: vertical.moving, onTransitionEnd, whenLayoutSettled };
}
