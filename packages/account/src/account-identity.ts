import type { KimiOAuthTokenRef, KimiAccountRequestOptions } from './account-types';
import type { AccountCredentials } from './credentials';
import { cacheBusinessId, tokenIdentity } from './token-identity';
import type { KimiTokenIdentity } from './types';
import { fetchManagedWorkspaces, kimiCodeWorkspacesUrl } from './workspaces';

const BUSINESS_ID_REQUEST_TIMEOUT_MS = 5_000;
const BUSINESS_ID_RETRY_COOLDOWN_MS = 5 * 60_000;

export class AccountIdentity {
  private readonly businessIdLookups = new Map<
    string,
    { readonly startedAt: number; readonly done: Promise<void> }
  >();

  constructor(private readonly credentials: AccountCredentials) {}

  async getCachedIdentity(
    providerName?: string,
    oauthRef?: KimiOAuthTokenRef,
  ): Promise<KimiTokenIdentity | null> {
    const accessToken = await this.credentials.resolve(providerName, { oauthRef }).manager.getCachedAccessToken();
    return accessToken === undefined ? null : tokenIdentity(this.credentials.homeDir, accessToken);
  }

  async ensureIdentity(
    providerName?: string,
    options: KimiAccountRequestOptions = {},
  ): Promise<KimiTokenIdentity | null> {
    const { manager } = this.credentials.resolve(providerName, options);
    const accessToken = await manager.getCachedAccessToken();
    if (accessToken === undefined) return null;
    const cached = tokenIdentity(this.credentials.homeDir, accessToken);
    if (cached.userId === undefined || cached.businessId !== undefined) return cached;
    await this.lookupBusinessId(cached.userId, accessToken, options.baseUrl);
    const current = await manager.getCachedAccessToken();
    return current === undefined ? null : tokenIdentity(this.credentials.homeDir, current);
  }

  private lookupBusinessId(
    userId: string,
    accessToken: string,
    baseUrl: string | undefined,
  ): Promise<void> {
    const previous = this.businessIdLookups.get(userId);
    if (
      previous !== undefined &&
      Date.now() - previous.startedAt < BUSINESS_ID_RETRY_COOLDOWN_MS
    ) {
      return previous.done;
    }
    const done = fetchManagedWorkspaces(kimiCodeWorkspacesUrl(baseUrl), accessToken, {
      ...this.credentials.requestInit(),
      timeoutMs: BUSINESS_ID_REQUEST_TIMEOUT_MS,
    })
      .then((result) => {
        const current =
          result.kind === 'ok' ? result.workspaces.find((entry) => entry.current) : undefined;
        if (current === undefined) return;
        return cacheBusinessId(
          this.credentials.homeDir,
          userId,
          current.kind === 'business' ? current.businessId : '',
        );
      })
      .catch(() => {});
    this.businessIdLookups.set(userId, { startedAt: Date.now(), done });
    return done;
  }
}

export async function resolveAccountIdentity(
  account: Pick<AccountIdentity, 'getCachedIdentity' | 'ensureIdentity'>,
  provider: string,
  auth: KimiAccountRequestOptions,
  options: {
    readonly waitForResolution: boolean;
    readonly onResolved: (identity: KimiTokenIdentity) => void;
  },
): Promise<KimiTokenIdentity | null> {
  const cached = await account.getCachedIdentity(provider, auth.oauthRef).catch(() => null);
  if (cached?.userId === undefined || cached.businessId !== undefined) return cached;
  const resolving = account.ensureIdentity(provider, auth).catch(() => null);
  if (options.waitForResolution) return (await resolving) ?? cached;
  void resolving.then((resolved) => {
    if (resolved !== null) options.onResolved(resolved);
  });
  return cached;
}
