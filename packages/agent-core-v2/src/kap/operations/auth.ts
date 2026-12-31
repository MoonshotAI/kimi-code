import { IOAuthService } from '#/features/auth/auth';
import { IAuthLegacyService } from '#/features/auth/authLegacy';

import type {
  OAuthLoginQuery,
  OAuthLoginStartRequest,
  OAuthLogoutRequest,
  OAuthQuotaResetCardActionQuery,
  OAuthQuotaResetCardParams,
  OAuthQuotaResetCardsQuery,
  OAuthQuotaResetCardUseRequest,
  OAuthWorkspaceSwitchRequest,
} from '../protocol/rest-oauth';
import type { KapOperationContext } from './context';

type AuthContext = Pick<KapOperationContext, 'core'>;
type OAuth = IOAuthService;

function oauth({ core }: AuthContext): OAuth {
  return core.accessor.get(IOAuthService);
}

/** Whether the harness has what it needs to talk to a model: a login or a configured key. */
export function getAuthSummary({ core }: AuthContext): ReturnType<IAuthLegacyService['get']> {
  return core.accessor.get(IAuthLegacyService).get();
}

/** Starts a device-code login and returns what the user has to open and enter. */
export function startOAuthLogin(context: AuthContext, body: OAuthLoginStartRequest): ReturnType<OAuth['startLogin']> {
  return oauth(context).startLogin(body.provider, { region: body.region });
}

/** The device-code login in progress, or `null` when there is none. */
export function getOAuthLoginFlow(
  context: AuthContext,
  query: OAuthLoginQuery,
): NonNullable<ReturnType<OAuth['getFlow']>> | null {
  return oauth(context).getFlow(query.provider) ?? null;
}

/** Cancels the device-code login in progress. */
export function cancelOAuthLogin(context: AuthContext, query: OAuthLoginQuery): ReturnType<OAuth['cancelLogin']> {
  return oauth(context).cancelLogin(query.provider);
}

/**
 * Signs the managed account out. A host that keeps something alive on the
 * login, such as a remote-control tunnel, winds it down around this call.
 */
export function logoutOAuth(context: AuthContext, body: OAuthLogoutRequest): ReturnType<OAuth['logout']> {
  return oauth(context).logout(body.provider, body.reason === 'revoked' ? { reason: 'revoked' } : undefined);
}

/** The signed-in account's usage summary. */
export function getManagedUsage(context: AuthContext, query: OAuthLoginQuery): ReturnType<OAuth['getManagedUsage']> {
  return oauth(context).getManagedUsage(query.provider);
}

/** The signed-in account's profile. */
export function getManagedUserInfo(
  context: AuthContext,
  query: OAuthLoginQuery,
): ReturnType<OAuth['getManagedUserInfo']> {
  return oauth(context).getManagedUserInfo(query.provider);
}

/** The personal and business workspaces of the signed-in account. */
export function listManagedWorkspaces(
  context: AuthContext,
  query: OAuthLoginQuery,
): ReturnType<OAuth['listManagedWorkspaces']> {
  return oauth(context).listManagedWorkspaces(query.provider);
}

/** Makes another workspace of the signed-in account the active one, without a new login. */
export function switchManagedWorkspace(
  context: AuthContext,
  body: OAuthWorkspaceSwitchRequest,
): ReturnType<OAuth['switchManagedWorkspace']> {
  return oauth(context).switchManagedWorkspace(body.target, body.provider);
}

/** Which region the client is in, which decides the login endpoints. */
export async function getOAuthRegion(
  context: AuthContext,
): Promise<{ region: Awaited<ReturnType<OAuth['getRegionAsync']>> }> {
  return { region: await oauth(context).getRegionAsync() };
}

/** The account's quota reset cards: the ones it can use and the recent ones it used. */
export function listQuotaResetCards(
  context: AuthContext,
  query: OAuthQuotaResetCardsQuery,
): ReturnType<OAuth['listQuotaResetCards']> {
  return oauth(context).listQuotaResetCards({
    provider: query.provider,
    language: query.language,
    pageSize: query.page_size,
    pageToken: query.page_token,
  });
}

/** Whether a quota reset card can be used right now, and why not when it cannot. */
export function getQuotaResetCardEligibility(
  context: AuthContext,
  { card_id }: OAuthQuotaResetCardParams,
  query: OAuthQuotaResetCardActionQuery,
): ReturnType<OAuth['getQuotaResetCardEligibility']> {
  return oauth(context).getQuotaResetCardEligibility(card_id, { provider: query.provider, language: query.language });
}

/** Redeems a quota reset card. */
export function useQuotaResetCard(
  context: AuthContext,
  { card_id }: OAuthQuotaResetCardParams,
  body: OAuthQuotaResetCardUseRequest,
): ReturnType<OAuth['useQuotaResetCard']> {
  return oauth(context).useQuotaResetCard(card_id, { provider: body.provider, language: body.language });
}
