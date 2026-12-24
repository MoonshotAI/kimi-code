import { computed, ref, toValue, type ComputedRef, type MaybeRefOrGetter } from 'vue';
import {
  defaultSessionInfoOrder,
  mergeSessionInfoOrder,
  moveSessionInfoItem,
  setSessionInfoItemHidden,
  type SessionInfoLayoutValue,
} from '../lib/sessionInfoLayout';
import { loadSessionInfoLayout, safeRemove, saveSessionInfoLayout, STORAGE_KEYS } from '../lib/storage';

const storedLayout = ref<SessionInfoLayoutValue>(loadSessionInfoLayout());

function updateLayout(next: SessionInfoLayoutValue): void {
  storedLayout.value = saveSessionInfoLayout(next);
}

export function useSessionInfoItemLayout() {
  function orderedKeys(cardKeys: MaybeRefOrGetter<readonly string[]> = []): ComputedRef<string[]> {
    return computed(() =>
      mergeSessionInfoOrder(storedLayout.value.order, defaultSessionInfoOrder(toValue(cardKeys))),
    );
  }

  function isItemHidden(key: string): boolean {
    return key !== 'context' && storedLayout.value.hidden.includes(key);
  }

  function moveItem(key: string, direction: 'up' | 'down', cardKeys: readonly string[]): void {
    const currentOrder = storedLayout.value.order;
    const effective = mergeSessionInfoOrder(currentOrder, defaultSessionInfoOrder(cardKeys));
    const nextEffective = moveSessionInfoItem(effective, key, direction);
    if (nextEffective.join('\n') === effective.join('\n')) return;
    const present = new Set(effective);
    const residual = currentOrder.filter((item) => !present.has(item));
    updateLayout({ ...storedLayout.value, order: [...nextEffective, ...residual] });
  }

  function setItemHidden(key: string, hidden: boolean): void {
    updateLayout({
      ...storedLayout.value,
      hidden: setSessionInfoItemHidden(storedLayout.value.hidden, key, hidden),
    });
  }

  function resetLayout(): void {
    storedLayout.value = { order: [], hidden: [] };
    safeRemove(STORAGE_KEYS.sessionInfoLayout);
  }

  function reloadLayoutFromStorage(): void {
    storedLayout.value = loadSessionInfoLayout();
  }

  return {
    orderedKeys,
    isItemHidden,
    moveItem,
    setItemHidden,
    resetLayout,
    reloadLayoutFromStorage,
  };
}
