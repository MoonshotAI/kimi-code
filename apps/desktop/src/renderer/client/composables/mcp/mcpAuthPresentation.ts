import { isDaemonApiError } from '../../../core/api';
import { copyTextToClipboard } from '../../../core/lib';
import { toast } from '../../client/toast';
import { showSuccessToast } from '../plugins/retryToast';
import type { McpAuthorizationViewState } from './useMcpAuthorization';

type Translate = (key: string, params?: Record<string, unknown>) => string;

export type McpAuthErrorKind = 'config' | 'failed';

const VALIDATION_FAILED_CODE = 40001;
const MCP_OAUTH_FAILED_CODE = 40929;

function mcpOAuthErrorReason(error: unknown): unknown {
  if (!isDaemonApiError(error) || error.code !== MCP_OAUTH_FAILED_CODE) return undefined;
  const details = error.details as { reason?: unknown } | null | undefined;
  return typeof details === 'object' && details !== null ? details.reason : undefined;
}

export function isMcpAuthCancelledError(error: unknown): boolean {
  return mcpOAuthErrorReason(error) === 'cancelled';
}

export function classifyMcpAuthError(error: unknown): McpAuthErrorKind {
  if (isDaemonApiError(error) && error.code === VALIDATION_FAILED_CODE) return 'config';
  return mcpOAuthErrorReason(error) === 'config' ? 'config' : 'failed';
}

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

export function showMcpAuthFailedToast(
  t: Translate,
  detail?: string,
  kind: McpAuthErrorKind = 'failed',
): void {
  const copyDetail = detail !== undefined && detail !== '' ? detail : undefined;
  toast({
    layout: 'bar',
    mode: 'replace',
    variant: 'danger',
    title: t(kind === 'config' ? 'plugins.authFailedCheckAuth' : 'plugins.authFailedRetry'),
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
