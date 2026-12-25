import { computed } from 'vue';
import { useKimiI18n } from '@moonshot-ai/app-i18n';
import { configStore } from '../stores/config';
import { sessionShellStore } from '../stores/sessionShell';
import { sessionListStore } from '../stores/sessionList';
import { sessionsStore } from '../stores/sessions';
import { useBrowserTabTitle } from './useBrowserTabTitle';
import { useDocumentTitle } from './useDocumentTitle';
import { useWorkspaceViews } from './useWorkspaceViews';

function createDocumentBaseTitle() {
  const { visibleWorkspace } = useWorkspaceViews();
  const browserTabTitle = useBrowserTabTitle();
  const { t } = useKimiI18n();
  const onProjectsPage = computed(() => sessionShellStore().mainView === 'projects');

  const activeSessionTitleForTab = computed<string>(() => {
    if (onProjectsPage.value) return t('projects.page.title');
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
    activeWorkspaceRoot: () => (onProjectsPage.value ? null : visibleWorkspace.value?.root ?? null),
    activeWorkspaceName: () => (onProjectsPage.value ? null : visibleWorkspace.value?.name ?? null),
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
