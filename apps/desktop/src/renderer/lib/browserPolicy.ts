import { computed, ref } from 'vue';

import {
  DEFAULT_BROWSER_POLICY_SNAPSHOT,
  type BrowserPolicySnapshot,
} from '../../shared/browser-policy';
import { getNativeBrowserBridge } from './nativeBrowser';

const current = ref<BrowserPolicySnapshot>(DEFAULT_BROWSER_POLICY_SNAPSHOT);
let initialized = false;

export const browserPolicy = computed(() => current.value);
export const browserPolicyMode = computed(() => current.value.mode);
export const browserManualAllowed = computed(() => current.value.mode === 'enabled');
export const browserFeatureDisabled = computed(() => current.value.mode === 'disabled');

export function initBrowserPolicy(): () => void {
  if (initialized) return () => {};
  const bridge = getNativeBrowserBridge();
  if (bridge?.browserGetPolicy === undefined || bridge.onBrowserPolicyChanged === undefined) {
    return () => {};
  }
  initialized = true;
  void bridge.browserGetPolicy()
    .then((next) => { current.value = next; })
    .catch(() => {});
  const unsubscribe = bridge.onBrowserPolicyChanged((next) => { current.value = next; });
  return () => {
    initialized = false;
    unsubscribe();
  };
}
