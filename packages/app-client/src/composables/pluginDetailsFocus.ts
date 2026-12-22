import { ref, type Ref } from 'vue';

const requestedDetailsPluginId = ref<string | null>(null);

export function requestPluginDetailsFocus(pluginId: string | null): void {
  requestedDetailsPluginId.value = pluginId;
}

export function getRequestedPluginDetailsFocus(): Ref<string | null> {
  return requestedDetailsPluginId;
}
