import { getStandaloneMainViewRoute } from '../../client/sessionRoute';
import { sessionShellStore } from '../../stores/sessionShell';

export function usePluginsNavigation() {
  function openPlugins(): void {
    getStandaloneMainViewRoute()?.open('plugins');
  }

  function closePlugins(): void {
    if (sessionShellStore().mainView !== 'plugins') return;
    getStandaloneMainViewRoute()?.close();
  }

  return { openPlugins, closePlugins };
}
