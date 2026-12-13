import { computed, readonly, ref, watch, type Ref } from 'vue';
import { loadSessionInfoBesidePanel, loadSessionInfoPanelEnabled, saveSessionInfoBesidePanel, saveSessionInfoPanelEnabled } from '@moonshot-ai/app-core/lib';

export const SESSION_INFO_SIDEBAR_WIDTH = 280;
export const SESSION_INFO_MIN_CONVERSATION_WIDTH = 680;
export const SESSION_INFO_SIDEBAR_THRESHOLD = SESSION_INFO_SIDEBAR_WIDTH + SESSION_INFO_MIN_CONVERSATION_WIDTH;

export type SessionInfoMode = 'sidebar' | 'floating';

export function sessionInfoModeForWidth(width: number): SessionInfoMode {
  return width >= SESSION_INFO_SIDEBAR_THRESHOLD ? 'sidebar' : 'floating';
}

export function sessionInfoPanelVisible(input: {
  enabled: boolean;
  eligible: boolean;
  activeSessionId?: string;
}): boolean {
  return input.enabled && input.eligible && input.activeSessionId !== undefined;
}

export function useSessionInfoLayout(input: {
  conversationWidth: Readonly<Ref<number>>;
  activeSessionId: Readonly<Ref<string | undefined>>;
  rightPanelOpen: Readonly<Ref<boolean>>;
  eligible: Readonly<Ref<boolean>>;
}) {
  const enabled = ref(loadSessionInfoPanelEnabled());
  const besidePanel = ref(loadSessionInfoBesidePanel());
  const floatingOpen = ref(false);
  const mode = computed<SessionInfoMode>(() => sessionInfoModeForWidth(input.conversationWidth.value));

  watch([mode, input.rightPanelOpen], () => {
    floatingOpen.value = false;
  }, { flush: 'sync' });

  const visible = computed(() => sessionInfoPanelVisible({
    enabled: mode.value === 'floating'
      ? floatingOpen.value
      : enabled.value && (!input.rightPanelOpen.value || besidePanel.value),
    eligible: input.eligible.value,
    activeSessionId: input.activeSessionId.value,
  }));

  function setEnabled(value: boolean): void {
    enabled.value = value;
    saveSessionInfoPanelEnabled(value);
  }

  function toggle(): void {
    if (mode.value === 'floating') {
      floatingOpen.value = !floatingOpen.value;
      if (floatingOpen.value && input.rightPanelOpen.value && !enabled.value) setEnabled(true);
      return;
    }
    if (!input.rightPanelOpen.value) {
      setEnabled(!enabled.value);
      return;
    }
    const show = !(enabled.value && besidePanel.value);
    besidePanel.value = show;
    saveSessionInfoBesidePanel(show);
    if (show && !enabled.value) setEnabled(true);
  }

  return { enabled, mode, visible, toggle };
}

export function useSessionInfoMotion(input: {
  shown: Readonly<Ref<boolean>>;
  mode: Readonly<Ref<SessionInfoMode>>;
  activeSessionId: Readonly<Ref<string | undefined>>;
  eligible: Readonly<Ref<boolean>>;
  rightPanelOpen: Readonly<Ref<boolean>>;
  layoutMoving: Readonly<Ref<boolean>>;
}): Readonly<Ref<boolean>> {
  const animated = ref(false);
  watch(
    () => [input.shown.value, input.mode.value, input.activeSessionId.value, input.eligible.value, input.rightPanelOpen.value] as const,
    ([shown, mode, sessionId, eligible, panelOpen], [wasShown, wasMode, wasSessionId, wasEligible, wasPanelOpen]) => {
      const sameContext = sessionId === wasSessionId && eligible === wasEligible;
      const followsLayout = mode !== wasMode || panelOpen !== wasPanelOpen;
      animated.value = (shown !== wasShown || mode !== wasMode) && sameContext && (!followsLayout || input.layoutMoving.value);
    },
  );
  return readonly(animated);
}
