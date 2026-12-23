import {
  isBusinessMembershipRevokedCode,
  ManagedKimiCodeModelsAuthError,
  OAuthUnauthorizedError,
  provisionManagedKimiCodeConfig,
  type KimiOAuthLoginOptions,
  type KimiOAuthLoginResult,
  type KimiOAuthToolkit,
  type LoginGrant,
  type ManagedKimiCodeProvisionResult,
  type ManagedKimiConfigAdapter,
  type ManagedKimiConfigShape,
} from '@moonshot-ai/kimi-code-account';

export class ManagedAuthFlow {
  constructor(
    private readonly toolkit: KimiOAuthToolkit<ManagedKimiConfigShape>,
    private readonly adapter: ManagedKimiConfigAdapter<ManagedKimiConfigShape>,
  ) {}

  login(
    providerName?: string,
    options: KimiOAuthLoginOptions = {},
  ): Promise<KimiOAuthLoginResult & { provision: ManagedKimiCodeProvisionResult }> {
    return this.toolkit.withLoginGrant(providerName, options, async (grant) => ({
      providerName: grant.providerName,
      ok: true as const,
      provision: await this.provisionLogin(grant, options.baseUrl),
    }));
  }

  private async provisionLogin(grant: LoginGrant, baseUrl: string | undefined) {
    const provision = (accessToken: string) =>
      provisionManagedKimiCodeConfig({
        accessToken,
        adapter: this.adapter,
        baseUrl,
        oauthKey: grant.oauthKey,
        oauthHost: grant.oauthHost,
        preserveDefaultModel: grant.hadToken,
        ...grant.requestInit(),
      });
    try {
      return await provision(grant.accessToken);
    } catch (error) {
      if (!(error instanceof OAuthUnauthorizedError) || !grant.hadToken || grant.usedDeviceLogin) {
        throw error;
      }
      if (
        error instanceof ManagedKimiCodeModelsAuthError &&
        isBusinessMembershipRevokedCode(error.errorCode)
      ) {
        return provision(await grant.authorizeDevice());
      }
    }

    try {
      return await provision(await grant.refresh());
    } catch (error) {
      if (!(error instanceof OAuthUnauthorizedError)) throw error;
      return provision(await grant.authorizeDevice());
    }
  }
}
