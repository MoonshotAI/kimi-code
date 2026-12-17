import { computed } from 'vue';
import { configStore } from '../stores/config';
import { sessionListStore } from '../stores/sessionList';
import { sessionsStore } from '../stores/sessions';
import { useBrowserTabTitle } from './useBrowserTabTitle';
import { useDocumentTitle } from './useDocumentTitle';
import { useWorkspaceViews } from './useWorkspaceViews';

function createDocumentBaseTitle() {
  const { visibleWorkspace } = useWorkspaceViews();
  const browserTabTitle = useBrowserTabTitle();

  const activeSessionTitleForTab = computed<string>(() => {
    const id = sessionsStore().activeSessionId;
    if (!id) return '';
    return (
      sessionsStore().sessions.find((s) => s.id === id)?.title ??
      sessionListStore().doneSessions.find((s) => s.id === id)?.title ??
      ''
    );
  });

  const documentBaseTitle = useDocumentTitle({
    webTitle: () => configStore().webTitle,
    activeWorkspaceRoot: () => visibleWorkspace.value?.root ?? null,
    activeWorkspaceName: () => visibleWorkspace.value?.name ?? null,
    activeSessionTitle: activeSessionTitleForTab,
    segments: browserTabTitle.segments,
  });

  return { documentBaseTitle };
}

let sharedTitle: ReturnType<typeof createDocumentBaseTitle> | undefined;

export function useDocumentBaseTitle() {
  sharedTitle ??= createDocumentBaseTitle();
  return sharedTitle;
}
