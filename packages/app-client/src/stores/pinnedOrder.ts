import { ref } from 'vue';
import { defineStore } from 'pinia';
import { shallowEqualArray } from '@moonshot-ai/app-core/api';
import {
  followUiPreferences,
  loadPinnedOrder,
  UI_PREFERENCE_KEYS,
  savePinnedOrder,
} from '@moonshot-ai/app-core/lib';
import { clientPinia } from './pinia';

export const usePinnedOrderStore = defineStore('kimi.pinnedOrder', () => {
  const pinnedOrder = ref<string[]>(loadPinnedOrder());
  followUiPreferences([UI_PREFERENCE_KEYS.sidebarPinnedOrder], () => {
    pinnedOrder.value = loadPinnedOrder();
  });

  function commitOrder(nextOrder: string[]): void {
    if (shallowEqualArray(pinnedOrder.value, nextOrder)) return;
    pinnedOrder.value = nextOrder;
    savePinnedOrder(nextOrder);
  }

  function removeKeys(keys: Iterable<string>): void {
    const stale = new Set(keys);
    if (stale.size === 0) return;
    const next = pinnedOrder.value.filter((existing) => !stale.has(existing));
    commitOrder(next);
  }

  return {
    pinnedOrder,
    commitOrder,
    removeKeys,
  };
});

export function pinnedOrderStore() {
  return usePinnedOrderStore(clientPinia);
}
