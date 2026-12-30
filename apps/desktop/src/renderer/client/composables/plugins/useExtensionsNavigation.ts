import { ref } from 'vue';
import { getStandaloneMainViewRoute } from '../../client/sessionRoute';
import { sessionShellStore } from '../../stores/sessionShell';
import { clearMarketplaceFocus, requestMarketplaceFocus } from './pluginDetailsFocus';
import type { PluginSourceView } from './usePluginDetails';

const requestedTab = ref<PluginSourceView | null>(null);

export function useExtensionsNavigation() {
  function openExtensions(options?: { tab?: PluginSourceView }): void {
    requestedTab.value = options?.tab ?? null;
    if (options?.tab === undefined) requestMarketplaceFocus();
    else clearMarketplaceFocus();
    getStandaloneMainViewRoute()?.open('extensions');
  }

  function closeExtensions(): void {
    if (sessionShellStore().mainView !== 'extensions') return;
    getStandaloneMainViewRoute()?.close();
  }

  function consumeRequestedTab(): PluginSourceView | null {
    const tab = requestedTab.value;
    requestedTab.value = null;
    return tab;
  }

  return { openExtensions, closeExtensions, requestedTab, consumeRequestedTab };
}
