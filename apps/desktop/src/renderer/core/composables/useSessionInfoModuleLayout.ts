import { readonly, ref } from 'vue';
import {
  clearSessionInfoModuleLayout,
  loadSessionInfoModuleLayout,
  saveSessionInfoModuleLayout,
  type SessionInfoModuleLayout,
} from '../lib/sessionInfoModules';

const layoutState = ref<SessionInfoModuleLayout>(loadSessionInfoModuleLayout());

function commit(next: SessionInfoModuleLayout): void {
  layoutState.value = next;
  saveSessionInfoModuleLayout(next);
}

export function useSessionInfoModuleLayout() {
  function setOrder(order: readonly string[]): void {
    commit({ order: [...order], hidden: [...layoutState.value.hidden] });
  }

  function setItemHidden(key: string, hidden: boolean): void {
    if (key === 'context') return;
    const rest = layoutState.value.hidden.filter(item => item !== key);
    commit({
      order: [...layoutState.value.order],
      hidden: hidden ? [...rest, key] : rest,
    });
  }

  function resetLayout(): void {
    layoutState.value = { order: [], hidden: [] };
    clearSessionInfoModuleLayout();
  }

  return {
    layout: readonly(layoutState),
    setOrder,
    setItemHidden,
    resetLayout,
  };
}
