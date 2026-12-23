import { computed, onScopeDispose, watch } from 'vue';
import {
  isBusinessMembershipRevokedCode,
  type QuotaResetCardActionOptions,
  type QuotaResetCardEligibilityResult,
  type QuotaResetCardsQuery,
  type QuotaResetCardsResult,
  type QuotaResetCardUseResult,
} from '@moonshot-ai/app-core/api';

import { authStore, type AccountDataStatus } from '../stores/auth';
import { useModelProvider } from './useModelProvider';

export type { AccountDataStatus };

export function useAccount() {
  const auth = authStore();
  const stopWatchers: Array<() => void> = [];

  const signedIn = computed(() => auth.signedIn);
  const userInfo = computed(() => auth.managedUserInfo);
  const isFree = computed(() => auth.isFree);
  const userInfoStatus = computed(() => auth.userInfoStatus);
  const workspacesStatus = computed(() => auth.workspacesStatus);
  const businessMember = computed<boolean | null>(() => {
    if (!auth.signedIn) return false;
    if (auth.workspacesStatus === 'ready') return auth.hasBusinessWorkspace;
    return auth.managedUserInfo?.workspaceName ? true : null;
  });
  const inBusinessWorkspace = computed<boolean | null>(() => {
    if (!auth.signedIn) return false;
    if (auth.workspacesStatus === 'ready') {
      const current = auth.currentManagedWorkspace;
      if (current !== null) return current.kind === 'business';
      if (!auth.hasBusinessWorkspace) return false;
    }
    return auth.managedUserInfo?.workspaceName ? true : null;
  });
  const settled = computed(
    () => auth.authChecked && auth.userInfoStatus !== 'loading' && auth.workspacesStatus !== 'loading',
  );

  function whenSettled(): Promise<void> {
    if (settled.value) return Promise.resolve();
    return new Promise((resolve) => {
      const stop = watch(settled, (value) => {
        if (!value) return;
        stop();
        resolve();
      });
      stopWatchers.push(stop);
    });
  }

  async function listQuotaResetCards(query?: QuotaResetCardsQuery): Promise<QuotaResetCardsResult> {
    const result = await useModelProvider().listQuotaResetCards(query);
    if (result.kind === 'error' && isBusinessMembershipRevokedCode(result.errorCode) && auth.signedIn) {
      void auth.handleBusinessMembershipRevoked();
    }
    return result;
  }

  async function getQuotaResetCardEligibility(
    cardId: string,
    options?: QuotaResetCardActionOptions,
  ): Promise<QuotaResetCardEligibilityResult> {
    const result = await useModelProvider().getQuotaResetCardEligibility(cardId, options);
    if (result.kind === 'error' && isBusinessMembershipRevokedCode(result.errorCode) && auth.signedIn) {
      void auth.handleBusinessMembershipRevoked();
    }
    return result;
  }

  async function useQuotaResetCard(
    cardId: string,
    options?: QuotaResetCardActionOptions,
  ): Promise<QuotaResetCardUseResult> {
    const result = await useModelProvider().useQuotaResetCard(cardId, options);
    if (result.kind === 'error' && isBusinessMembershipRevokedCode(result.errorCode) && auth.signedIn) {
      void auth.handleBusinessMembershipRevoked();
    }
    return result;
  }

  onScopeDispose(() => {
    for (const stop of stopWatchers) stop();
  });

  return {
    signedIn,
    userInfo,
    isFree,
    userInfoStatus,
    workspacesStatus,
    businessMember,
    inBusinessWorkspace,
    whenSettled,
    listQuotaResetCards,
    getQuotaResetCardEligibility,
    useQuotaResetCard,
  };
}
