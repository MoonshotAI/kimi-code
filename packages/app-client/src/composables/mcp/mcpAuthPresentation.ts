import { copyTextToClipboard } from '@moonshot-ai/app-core/lib';
import { toast } from '../../client/toast';
import { showSuccessToast } from '../plugins/retryToast';
import type { McpAuthorizationViewState } from './useMcpAuthorization';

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

export function isMcpAuthInProgress(state: McpAuthorizationViewState | undefined): boolean {
  return state !== undefined && state.phase !== 'idle';
}

export function isMcpAuthCancellable(state: McpAuthorizationViewState | undefined): boolean {
  return state?.phase === 'waiting' || state?.phase === 'starting';
}

export function showMcpAuthFailedToast(t: Translate, detail?: string): void {
  const copyDetail = detail !== undefined && detail !== '' ? detail : undefined;
  toast({
    layout: 'bar',
    mode: 'replace',
    variant: 'danger',
    title: t('plugins.authFailedCheckAuth'),
    ...(copyDetail === undefined
      ? {}
      : {
          actions: [
            {
              label: t('plugins.copyErrorDetails'),
              onClick: () => {
                void copyTextToClipboard(copyDetail).then((ok) => {
                  if (ok) showSuccessToast(t('plugins.copied'));
                });
              },
            },
          ],
        }),
  });
}

export function showMcpResetFailedToast(t: Translate, detail?: string): void {
  toast({
    mode: 'replace',
    variant: 'danger',
    title: t('plugins.resetAuthFailed'),
    message: detail,
    duration: 5_000,
  });
}
