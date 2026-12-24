import type { KimiAccountRequestOptions, KimiOAuthWorkspaceSwitchResult, WorkspaceGrant } from './account-types';
import {
  BUSINESS_MEMBERSHIP_REVOKED_MESSAGE,
  BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
  BUSINESS_WORKSPACE_DISABLED_MESSAGE,
  BusinessMembershipRevokedError,
  isBusinessMembershipRevokedCode,
} from './business-membership';
import type { AccountCredential, AccountCredentials } from './credentials';
import { OAuthUnauthorizedError, OAuthWorkspaceSwitchError } from './errors';
import type { OAuthManager } from './oauth-manager';
import { cacheBusinessId, userIdFromAccessToken } from './token-identity';
import { kimiCodeUserInfoUrl } from './user-info';
import {
  fetchManagedAccountProfile,
  fetchManagedWorkspaces,
  kimiCodeWorkspacesUrl,
  type WorkspaceTarget,
} from './workspaces';

export async function switchWorkspace<T>(
  credentials: AccountCredentials,
  { manager, name, oauthKey, oauthHost }: AccountCredential,
  target: WorkspaceTarget,
  options: KimiAccountRequestOptions,
  use?: (grant: WorkspaceGrant) => Promise<{ value?: T; warning?: string }>,
): Promise<KimiOAuthWorkspaceSwitchResult & { value?: T }> {
  const warnings: string[] = [];
  let switchedAccessToken: string;
  try {
    const switched = await manager.switchWorkspace(target);
    switchedAccessToken = switched.accessToken;
  } catch (error) {
    if (
      error instanceof OAuthWorkspaceSwitchError &&
      error.committed &&
      error.token !== undefined
    ) {
      switchedAccessToken = error.token.accessToken;
      warnings.push(error.message);
    } else if (
      error instanceof OAuthWorkspaceSwitchError &&
      !error.committed &&
      error.oauthError === 'invalid_grant'
    ) {
      throw await classifyInvalidGrantSwitchError(error, target, manager, options, credentials);
    } else {
      throw error;
    }
  }

  const switchedUserId = userIdFromAccessToken(switchedAccessToken);
  if (switchedUserId !== undefined) {
    await cacheBusinessId(
      credentials.homeDir,
      switchedUserId,
      target.kind === 'business' ? target.businessId : '',
    );
  }

  let superseded = false;
  const isCurrent = async (): Promise<boolean> => {
    if ((await manager.getCachedAccessToken()) !== switchedAccessToken) superseded = true;
    return !superseded;
  };
  const supersededResult = async (): Promise<KimiOAuthWorkspaceSwitchResult> => {
    if (!(await manager.hasToken())) {
      throw new OAuthUnauthorizedError(`No token for "${name}". Run /login to authenticate.`);
    }
    return { providerName: name, ok: true, target };
  };
  if (!(await isCurrent())) return supersededResult();

  let value: T | undefined;
  if (use) {
    const result = await use({
      providerName: name,
      accessToken: switchedAccessToken,
      oauthKey,
      oauthHost,
      isCurrent,
      requestInit: () => credentials.requestInit(),
    });
    if (superseded || !(await isCurrent())) return supersededResult();
    value = result.value;
    if (result.warning !== undefined) warnings.push(result.warning);
  }

  const profileRes = await fetchManagedAccountProfile({
    userInfoUrl: kimiCodeUserInfoUrl(options.baseUrl),
    workspacesUrl: kimiCodeWorkspacesUrl(options.baseUrl),
    accessToken: switchedAccessToken,
    ...credentials.requestInit(),
  });
  if (!(await isCurrent())) return supersededResult();
  const profile = profileRes.kind === 'ok' ? profileRes.profile : undefined;
  if (profileRes.kind === 'error') {
    warnings.push(profileRes.message);
  }

  const warning = warnings.length > 0 ? warnings.join(' ') : undefined;
  return {
    providerName: name,
    ok: true,
    target,
    ...(value !== undefined ? { value } : {}),
    ...(profile !== undefined ? { profile } : {}),
    ...(warning !== undefined ? { warning } : {}),
  };
}

async function classifyInvalidGrantSwitchError(
  error: OAuthWorkspaceSwitchError,
  target: WorkspaceTarget,
  manager: OAuthManager,
  options: KimiAccountRequestOptions,
  credentials: AccountCredentials,
): Promise<Error> {
  const accessToken = await manager.getCachedAccessToken();
  if (accessToken === undefined) {
    return error;
  }
  const workspacesResult = await fetchManagedWorkspaces(
    kimiCodeWorkspacesUrl(options.baseUrl),
    accessToken,
    credentials.requestInit(),
  );
  if (workspacesResult.kind === 'error') {
    if (isBusinessMembershipRevokedCode(workspacesResult.errorCode)) {
      return new BusinessMembershipRevokedError(workspacesResult.errorCode);
    }
    return error;
  }
  if (target.kind === 'business' && workspacesResult.workspaces.length > 0) {
    const matched = workspacesResult.workspaces.find(
      (ws) => ws.kind === 'business' && ws.businessId === target.businessId,
    );
    if (matched === undefined) {
      return new OAuthWorkspaceSwitchError(BUSINESS_MEMBERSHIP_REVOKED_MESSAGE, {
        status: 401,
        oauthError: 'REASON_BUSINESS_MEMBER_REMOVED',
        committed: false,
        revokedScope: 'target',
        cause: error,
      });
    }
    if (matched.disabled) {
      return new OAuthWorkspaceSwitchError(BUSINESS_WORKSPACE_DISABLED_MESSAGE, {
        status: error.status ?? 403,
        oauthError: BUSINESS_WORKSPACE_DISABLED_ERROR_CODE,
        committed: false,
        cause: error,
      });
    }
  }
  return error;
}
