import { computed, onScopeDispose, watch } from 'vue';

import { authStore, type AccountDataStatus } from '../stores/auth';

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
  };
}
