import {
  activeBusinessWorkspaceName,
  BusinessMembershipRevokedError,
  OAuthWorkspaceSwitchError,
} from '@moonshot-ai/kimi-code-oauth';
import {
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  isBusinessMembershipRevokedCode,
  type ManagedAccountProfile,
} from '@moonshot-ai/kimi-code-sdk';

import { t } from '#/i18n';
import type { ManagedWorkspaceSummary } from '../types';

export function fallbackBusinessWorkspaceName(): string {
  return t('tui.commands.workspace.fallbackWorkspaceName');
}

export interface RevokedWorkspaceLookupHost {
  readonly state?: {
    readonly appState?: {
      readonly managedWorkspace?: ManagedWorkspaceSummary | null;
    };
  };
  readonly authFlow?: {
    readonly lastBusinessWorkspaceName?: () => string | undefined;
  };
}

export interface RevokedWorkspaceHost extends RevokedWorkspaceLookupHost {
  readonly authFlow?: {
    readonly handleBusinessMembershipRevoked: (
      workspaceNameFallback?: string,
      options?: { readonly useFallbackOnly?: boolean },
    ) => Promise<void> | void;
    readonly waitForRevocationLogout?: () => Promise<void>;
    readonly lastBusinessWorkspaceName?: () => string | undefined;
  };
}

function trimmedNonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function toManagedWorkspaceSummary(profile: ManagedAccountProfile): ManagedWorkspaceSummary {
  const workspaceName = activeBusinessWorkspaceName(profile);
  return {
    hasBusinessWorkspace: profile.hasBusinessWorkspace,
    ...(workspaceName !== undefined ? { workspaceName } : {}),
    ...(profile.statusWorkspaceLine !== undefined
      ? { statusWorkspaceLine: profile.statusWorkspaceLine }
      : {}),
    ...(profile.planLabel !== undefined ? { planLabel: profile.planLabel } : {}),
  };
}

export function firstNonEmptyWorkspaceName(
  ...candidates: readonly (string | undefined)[]
): string | undefined {
  for (const candidate of candidates) {
    const trimmed = trimmedNonEmpty(candidate);
    if (trimmed !== undefined) return trimmed;
  }
  return undefined;
}

export function resolveRevokedWorkspaceName(
  host: RevokedWorkspaceLookupHost,
  fallback?: string,
): string | undefined {
  return firstNonEmptyWorkspaceName(
    host.state?.appState?.managedWorkspace?.workspaceName,
    host.authFlow?.lastBusinessWorkspaceName?.(),
    fallback,
  );
}

export function isBusinessMembershipRevokedResult(result: {
  readonly errorCode?: unknown;
  readonly message: string;
}): boolean {
  return (
    isBusinessMembershipRevokedCode(result.errorCode) ||
    result.message === BUSINESS_MEMBERSHIP_REVOKED_MESSAGE
  );
}

export function isBusinessMembershipRevokedError(error: unknown, message: string): boolean {
  if (message === BUSINESS_MEMBERSHIP_REVOKED_MESSAGE) return true;
  if (error instanceof BusinessMembershipRevokedError) return true;
  if (error instanceof OAuthWorkspaceSwitchError) {
    return isBusinessMembershipRevokedCode(error.oauthError);
  }
  if (error !== null && typeof error === 'object' && 'errorCode' in error) {
    return isBusinessMembershipRevokedCode((error as { errorCode?: unknown }).errorCode);
  }
  return false;
}

export function formatCliBusinessMembershipRevokedMessage(workspaceName?: string): string {
  const target = trimmedNonEmpty(workspaceName) ?? fallbackBusinessWorkspaceName();
  return t('tui.commands.workspace.revokedMessage', { workspace: target });
}

export function revokeCliBusinessMembership(
  host: RevokedWorkspaceHost,
  options?: {
    readonly fallbackWorkspaceName?: string;
    readonly useFallbackOnly?: boolean;
    readonly clearFallback?: () => void;
  },
): string {
  const workspaceName =
    options?.useFallbackOnly === true
      ? firstNonEmptyWorkspaceName(options.fallbackWorkspaceName)
      : resolveRevokedWorkspaceName(host, options?.fallbackWorkspaceName);
  if (host.authFlow !== undefined) {
    if (options?.useFallbackOnly === true) {
      void host.authFlow.handleBusinessMembershipRevoked(workspaceName, {
        useFallbackOnly: true,
      });
    } else {
      void host.authFlow.handleBusinessMembershipRevoked(workspaceName);
    }
  } else {
    options?.clearFallback?.();
  }
  return formatCliBusinessMembershipRevokedMessage(workspaceName);
}
