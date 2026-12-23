import { ref, type Ref } from 'vue';

const requestedDetailsPluginId = ref<string | null>(null);
const requestedInstalledListFocus = ref(false);

export function requestPluginDetailsFocus(pluginId: string | null): void {
  requestedDetailsPluginId.value = pluginId;
  if (pluginId !== null) {
    requestedInstalledListFocus.value = false;
  }
}

export function getRequestedPluginDetailsFocus(): Ref<string | null> {
  return requestedDetailsPluginId;
}

export function requestPluginsInstalledListFocus(): void {
  requestedDetailsPluginId.value = null;
  requestedInstalledListFocus.value = true;
}

export function clearPluginsInstalledListFocus(): void {
  requestedInstalledListFocus.value = false;
}

export function getRequestedPluginsInstalledListFocus(): Ref<boolean> {
  return requestedInstalledListFocus;
}
