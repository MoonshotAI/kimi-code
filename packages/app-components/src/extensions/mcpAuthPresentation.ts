import { toast } from '@moonshot-ai/app-client/client';
import type { McpAuthorizationViewState } from '@moonshot-ai/app-client/composables';

type Translate = (key: string, params?: Record<string, unknown>) => string;

export function isMcpAuthVisible(state: McpAuthorizationViewState | undefined): state is McpAuthorizationViewState {
  if (state === undefined) return false;
  return state.status === 'oauth-required' ||
    state.status === 'oauth-expired' ||
    state.status === 'oauth-authorized' ||
    state.phase !== 'idle' ||
    state.error !== undefined ||
    state.cancelled === true;
}

export function isMcpAuthAuthorized(state: McpAuthorizationViewState | undefined): boolean {
  return state?.status === 'oauth-authorized';
}

export function showMcpAuthFailedToast(t: Translate): void {
  toast({
    layout: 'bar',
    mode: 'replace',
    variant: 'danger',
    title: t('extensions.authFailedRetry'),
    duration: 4_000,
  });
}

export function showMcpResetFailedToast(t: Translate, detail?: string): void {
  toast({
    mode: 'replace',
    variant: 'danger',
    title: t('extensions.resetAuthFailed'),
    message: detail,
    duration: 5_000,
  });
}
