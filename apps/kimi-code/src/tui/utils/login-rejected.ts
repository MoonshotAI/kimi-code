import { BUSINESS_MEMBERSHIP_REVOKED_MESSAGE, ErrorCodes } from '@moonshot-ai/kimi-code-sdk/lite';

import { t } from '#/tui/i18n';
import type { ColorToken } from '#/tui/theme';

import {
  DEFAULT_OAUTH_PROVIDER_NAME,
  OAUTH_LOGIN_REQUIRED_STARTUP_NOTICE,
} from '../constant/kimi-tui';
import type { AppState } from '../types';
import { revokeCliBusinessMembership, type RevokedWorkspaceHost } from './business-membership';

export interface ProviderRefreshFailure {
  readonly provider: string;
  readonly reason: string;
}

export type ProviderRefreshFailureHost = RevokedWorkspaceHost & {
  readonly authFlow?: { noteManagedLoginRejected?(): Promise<boolean> };
  showError(message: string): void;
  showStatus(message: string, color?: ColorToken): void;
};

export function isRejectedManagedLoginError(
  error: { readonly code: string; readonly details?: Record<string, unknown> | undefined },
  appState: Pick<AppState, 'model' | 'availableModels'>,
): boolean {
  if (error.code !== ErrorCodes.PROVIDER_AUTH_ERROR) return false;
  if (error.details?.['statusCode'] !== 401) return false;
  const alias = (appState.availableModels as AppState['availableModels'] | undefined)?.[
    appState.model.trim()
  ];
  return alias?.provider === DEFAULT_OAUTH_PROVIDER_NAME;
}

export async function showProviderRefreshFailures(
  host: ProviderRefreshFailureHost,
  failures: readonly ProviderRefreshFailure[],
): Promise<void> {
  let membershipRevoked = false;
  for (const failure of failures) {
    const managed = failure.provider === DEFAULT_OAUTH_PROVIDER_NAME;
    if (managed && failure.reason === BUSINESS_MEMBERSHIP_REVOKED_MESSAGE) {
      host.showError(revokeCliBusinessMembership(host));
      membershipRevoked = true;
      continue;
    }
    if (managed && (await host.authFlow?.noteManagedLoginRejected?.()) === true) {
      host.showStatus(t(OAUTH_LOGIN_REQUIRED_STARTUP_NOTICE), 'warning');
      continue;
    }
    host.showStatus(
      t({
        en: `Skipped refreshing ${failure.provider}: ${failure.reason}`,
        zh: `已跳过刷新 ${failure.provider}：${failure.reason}`,
      }),
      'warning',
    );
  }
  if (membershipRevoked) {
    await host.authFlow?.waitForRevocationLogout?.();
  }
}
