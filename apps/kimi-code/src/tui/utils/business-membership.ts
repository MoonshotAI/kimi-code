import {
  activeBusinessWorkspaceName,
  BusinessMembershipRevokedError,
  formatBusinessWorkspaceName,
  OAuthWorkspaceSwitchError,
} from '@moonshot-ai/kimi-code-account';
import {
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  isBusinessMembershipRevokedCode,
  type ManagedAccountProfile,
} from '@moonshot-ai/kimi-code-sdk/lite';

import { t } from '#/tui/i18n';

import type { ManagedWorkspaceSummary } from '../types';

export const FALLBACK_BUSINESS_WORKSPACE_NAME = 'your business workspace';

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

export function businessWorkspaceLabel(name: string): string {
  return t({ en: formatBusinessWorkspaceName(name), zh: trimmedNonEmpty(name) ?? '未设置' });
}

function statusWorkspaceLine(
  profile: ManagedAccountProfile,
  workspaceName: string | undefined,
): string | undefined {
  const { nickname, statusWorkspaceLine: line, workspaces } = profile;
  if (line === undefined) return undefined;
  const inBusiness = workspaces.some((entry) => entry.current && entry.kind === 'business');
  const label = workspaceName ?? (inBusiness ? '未设置' : '个人空间');
  return t({ en: line, zh: nickname ? `${nickname} · ${label}` : label });
}

export function toManagedWorkspaceSummary(profile: ManagedAccountProfile): ManagedWorkspaceSummary {
  const workspaceName = activeBusinessWorkspaceName(profile);
  const line = statusWorkspaceLine(profile, workspaceName);
  return {
    hasBusinessWorkspace: profile.hasBusinessWorkspace,
    ...(workspaceName !== undefined ? { workspaceName } : {}),
    ...(line !== undefined ? { statusWorkspaceLine: line } : {}),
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
  const name = trimmedNonEmpty(workspaceName);
  return t({
    en: `You have been removed from ${name ?? FALLBACK_BUSINESS_WORKSPACE_NAME}. Run /login to sign in to another workspace, or contact your workspace administrator.`,
    zh:
      name === undefined
        ? '你已被移出企业空间。运行 /login 登录其他工作空间，或联系企业管理员。'
        : `你已被移出「${name}」。运行 /login 登录其他工作空间，或联系企业管理员。`,
  });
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
