import { ref, type Ref } from 'vue';

const requestedDetailsPluginId = ref<string | null>(null);
const requestedInstalledListFocus = ref(false);
const requestedMarketplaceFocus = ref(false);

export function requestPluginDetailsFocus(pluginId: string | null): void {
  requestedDetailsPluginId.value = pluginId;
  if (pluginId !== null) {
    requestedInstalledListFocus.value = false;
    requestedMarketplaceFocus.value = false;
  }
}

export function getRequestedPluginDetailsFocus(): Ref<string | null> {
  return requestedDetailsPluginId;
}

export function requestPluginsInstalledListFocus(): void {
  requestedDetailsPluginId.value = null;
  requestedMarketplaceFocus.value = false;
  requestedInstalledListFocus.value = true;
}

export function requestMarketplaceFocus(): void {
  requestedDetailsPluginId.value = null;
  requestedInstalledListFocus.value = false;
  requestedMarketplaceFocus.value = true;
}

export function clearMarketplaceFocus(): void {
  requestedMarketplaceFocus.value = false;
}

export function getRequestedMarketplaceFocus(): Ref<boolean> {
  return requestedMarketplaceFocus;
}

export function clearPluginsInstalledListFocus(): void {
  requestedInstalledListFocus.value = false;
}

export function getRequestedPluginsInstalledListFocus(): Ref<boolean> {
  return requestedInstalledListFocus;
}
