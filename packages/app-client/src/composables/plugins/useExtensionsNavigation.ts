import { getStandaloneMainViewRoute } from '../../client/sessionRoute';
import { sessionShellStore } from '../../stores/sessionShell';

export function useExtensionsNavigation() {
  function openExtensions(): void {
    getStandaloneMainViewRoute()?.open('extensions');
  }

  function closeExtensions(): void {
    if (sessionShellStore().mainView !== 'extensions') return;
    getStandaloneMainViewRoute()?.close();
  }

  return { openExtensions, closeExtensions };
}
