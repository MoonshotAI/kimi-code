import { ref } from 'vue';
import { defineStore } from 'pinia';
import { logWarn } from '@moonshot-ai/app-core/lib';
import type {
  AgentRunsUserInfo,
  OAuthLoginStartResult,
} from '@moonshot-ai/app-core/api';

import { getClientApi } from '../client/api';
import { clientPinia } from './pinia';

export const useAgentRunsSsoStore = defineStore('agentruns.sso', () => {
  const signedIn = ref(false);
  const oauthHost = ref('');
  const clientId = ref('');
  const userInfo = ref<AgentRunsUserInfo | null>(null);
  const loading = ref(false);

  async function refreshStatus(): Promise<void> {
    loading.value = true;
    try {
      const api = getClientApi();
      const status = await api.getAgentRunsSsoStatus();
      signedIn.value = status.signedIn;
      oauthHost.value = status.oauthHost;
      clientId.value = status.clientId;
      if (status.userInfo) {
        userInfo.value = status.userInfo;
      } else if (!status.signedIn) {
        userInfo.value = null;
      }
      if (status.signedIn) {
        await refreshUserInfo();
      }
    } catch {
      signedIn.value = false;
      userInfo.value = null;
    } finally {
      loading.value = false;
    }
  }

  async function refreshUserInfo(): Promise<void> {
    try {
      const result = await getClientApi().getAgentRunsSsoUserInfo();
      if (result.kind === 'ok') {
        signedIn.value = true;
        userInfo.value = result.userInfo;
      } else if (result.kind === 'unauthenticated') {
        signedIn.value = false;
        userInfo.value = null;
      }
    } catch {
    }
  }

  async function startLogin(): Promise<OAuthLoginStartResult | { error: string }> {
    try {
      return await getClientApi().startAgentRunsSsoLogin();
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }

  async function pollLogin() {
    try {
      return await getClientApi().pollAgentRunsSsoLogin();
    } catch (error) {
      logWarn('[kimi-code] pollAgentRunsSsoLogin failed', error);
      return null;
    }
  }

  async function cancelLogin(): Promise<void> {
    await getClientApi().cancelAgentRunsSsoLogin();
  }

  async function logout(): Promise<void> {
    await getClientApi().logoutAgentRunsSso();
    signedIn.value = false;
    userInfo.value = null;
  }

  function reset(): void {
    signedIn.value = false;
    userInfo.value = null;
    loading.value = false;
  }

  return {
    signedIn,
    oauthHost,
    clientId,
    userInfo,
    loading,
    refreshStatus,
    refreshUserInfo,
    startLogin,
    pollLogin,
    cancelLogin,
    logout,
    reset,
  };
});

export function agentRunsSsoStore() {
  return useAgentRunsSsoStore(clientPinia);
}
