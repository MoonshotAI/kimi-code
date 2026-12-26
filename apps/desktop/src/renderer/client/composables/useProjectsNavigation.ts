import { getStandaloneMainViewRoute } from '../client/sessionRoute';
import { sessionShellStore } from '../stores/sessionShell';

export function useProjectsNavigation() {
  function openProjects(): void {
    getStandaloneMainViewRoute()?.open('projects');
  }

  function closeProjects(): void {
    if (sessionShellStore().mainView !== 'projects') return;
    getStandaloneMainViewRoute()?.close();
  }

  function clearChatBehindProjects(): boolean {
    if (sessionShellStore().mainView !== 'projects') return false;
    getStandaloneMainViewRoute()?.leaveToDraft();
    return true;
  }

  function leaveProjectChat(): void {
    getStandaloneMainViewRoute()?.leaveToDraft();
  }

  return { openProjects, closeProjects, clearChatBehindProjects, leaveProjectChat };
}
