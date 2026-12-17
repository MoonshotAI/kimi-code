import { ref } from 'vue';
import { defineStore } from 'pinia';
import type { MainView } from '@moonshot-ai/app-core/lib';
import { clientPinia } from './pinia';

export const useSessionShellStore = defineStore('kimi.sessionShell', () => {
  const mainView = ref<MainView>('chat');
  const sessionLoading = ref(false);
  const loading = ref(false);

  return {
    mainView,
    sessionLoading,
    loading,
  };
});

export function sessionShellStore() {
  return useSessionShellStore(clientPinia);
}
