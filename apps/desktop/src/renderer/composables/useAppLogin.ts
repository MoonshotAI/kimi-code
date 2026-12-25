import { computed } from 'vue';
import type { OAuthRegion } from '../api/types';
import { useAppDialogs, useConfirmDialog, useModelProvider, useWorkspaceBoot } from '../client/composables';
import { authStore, hostsStore } from '../client/stores';
import type { Translator } from '../core/contracts';
import { resolveUpgradeRegion, setUpgradeRegionProbe } from '../core/lib';

export function useAppLogin({ t, onHostLogin }: { t: Translator; onHostLogin: (hostId: string) => void }) {
  const { showLogin, completeOnboarding, handleLoginSuccess } = useAppDialogs();
  const { startOAuthLogin, pollOAuthLogin, cancelOAuthLogin, getOAuthRegion } = useModelProvider();
  const { load } = useWorkspaceBoot();
  const { confirm } = useConfirmDialog();
  const { checkAuth, logout } = authStore();

  setUpgradeRegionProbe(() => getOAuthRegion());

  function refreshUpgradeRegion(): void {
    void resolveUpgradeRegion(() => getOAuthRegion());
  }

  async function confirmLogout(): Promise<void> {
    await confirm({
      title: t('sidebar.logoutConfirmTitle'),
      message: t('sidebar.logoutConfirmMessage'),
      variant: 'danger',
      action: async () => {
        await logout();
        refreshUpgradeRegion();
      },
    });
  }

  async function handleWizardLoginSuccess(): Promise<void> {
    completeOnboarding();
    await checkAuth();
    await load();
    refreshUpgradeRegion();
  }

  const hostLoginId = computed(() => hostsStore().loginHostId);
  const hostLoginTitle = computed(() => {
    const hostId = hostLoginId.value;
    return hostId === null ? undefined : t('login.hostTitle', { name: hostsStore().hostLabel(hostId, t) });
  });

  function finishHostLogin(hostId: string): void {
    onHostLogin(hostId);
    hostsStore().finishLogin();
  }

  const localLogin = {
    start: (region?: OAuthRegion) => startOAuthLogin(region),
    poll: () => pollOAuthLogin(),
    cancel: () => cancelOAuthLogin(),
    region: () => getOAuthRegion(),
  };
  const hostLogin: typeof localLogin = {
    start: (region) => hostsStore().startLogin(region),
    poll: () => hostsStore().pollLogin(),
    cancel: () => hostsStore().cancelLogin(),
    region: () => hostsStore().loginRegion(),
  };
  const loginFlow = computed(() => (hostLoginId.value !== null ? hostLogin : localLogin));
  const loginDialogOpen = computed(() => showLogin.value || hostLoginId.value !== null);

  async function onLoginSuccess(): Promise<void> {
    if (hostLoginId.value !== null) finishHostLogin(hostLoginId.value);
    else await handleLoginSuccess();
  }

  function closeLoginDialog(): void {
    if (hostLoginId.value !== null) hostsStore().closeLogin();
    else showLogin.value = false;
  }

  return {
    refreshUpgradeRegion,
    confirmLogout,
    handleWizardLoginSuccess,
    localLogin,
    loginFlow,
    loginDialogOpen,
    hostLoginId,
    hostLoginTitle,
    onLoginSuccess,
    closeLoginDialog,
  };
}
