import { getStandaloneMainViewRoute } from '../../client/sessionRoute';
import { sessionShellStore } from '../../stores/sessionShell';
import { requestMarketplaceFocus } from './pluginDetailsFocus';

export function useExtensionsNavigation() {
  function openExtensions(): void {
    requestMarketplaceFocus();
    getStandaloneMainViewRoute()?.open('extensions');
  }

  function closeExtensions(): void {
    if (sessionShellStore().mainView !== 'extensions') return;
    getStandaloneMainViewRoute()?.close();
  }

  return { openExtensions, closeExtensions };
}
