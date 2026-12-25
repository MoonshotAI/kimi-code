import { computed, type ComputedRef } from 'vue';
import { useWorkspaceViews } from '../../client/composables';
import { useUiPlugins } from '../../client/plugins';
import { sessionShellStore, sessionsStore } from '../../client/stores';

export function useSidebarHighlight(): {
  activeSessionId: ComputedRef<string>;
  activeWorkspaceId: ComputedRef<string | null>;
} {
  const { activePluginPageKey } = useUiPlugins();
  const sessionStore = sessionsStore();
  const { activeWorkspaceId } = useWorkspaceViews();
  const chatVisible = computed(() => sessionShellStore().mainView === 'chat' && activePluginPageKey.value === null);

  return {
    activeSessionId: computed(() => (chatVisible.value ? (sessionStore.activeSessionId ?? '') : '')),
    activeWorkspaceId: computed(() => (chatVisible.value ? activeWorkspaceId.value : null)),
  };
}
