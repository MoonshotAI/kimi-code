import {
  isBusinessMembershipRevokedCode,
  KIMI_CODE_PROVIDER_NAME,
  type KimiOAuthTokenRef,
  type KimiOAuthWorkspaceOptions,
  type KimiOAuthWorkspaceSwitchResult,
  type WorkspaceTarget,
  OAuthUnauthorizedError,
  type KimiOAuthLoginOptions,
  type KimiOAuthLoginResult,
  type KimiOAuthToolkit,
  type LoginGrant,
} from '@moonshot-ai/kimi-code-account';
import {
  ManagedKimiCodeModelsAuthError,
  provisionManagedKimiCodeConfig,
  type ManagedKimiCodeProvisionResult,
  type ManagedKimiConfigAdapter,
  type ManagedKimiConfigShape,
} from '#/features/providerCatalog/config/managedModels';

export class ManagedAuthFlow {
  constructor(
    readonly account: KimiOAuthToolkit,
    private readonly adapter: ManagedKimiConfigAdapter<ManagedKimiConfigShape>,
  ) {}

  logout(providerName?: string, oauthRef?: KimiOAuthTokenRef) {
    return this.account.withLogout(providerName, oauthRef, async (name) => {
      if (name !== KIMI_CODE_PROVIDER_NAME || this.adapter.remove === undefined) return;
      const config = await this.adapter.read();
      this.adapter.remove(config);
      await this.adapter.write(config);
    });
  }

  async switchWorkspace(
    target: WorkspaceTarget,
    providerName?: string,
    options: KimiOAuthWorkspaceOptions = {},
  ): Promise<KimiOAuthWorkspaceSwitchResult & { provision?: ManagedKimiCodeProvisionResult }> {
    const { value, ...result } = await this.account.withWorkspaceGrant<ManagedKimiCodeProvisionResult>(
      target,
      providerName,
      options,
      async (grant) => {
        try {
          const provision = await provisionManagedKimiCodeConfig({
            accessToken: grant.accessToken,
            adapter: {
              ...this.adapter,
              write: async (config) => {
                if (await grant.isCurrent()) await this.adapter.write(config);
              },
            },
            baseUrl: options.baseUrl,
            oauthKey: grant.oauthKey,
            oauthHost: grant.oauthHost,
            preserveDefaultModel: true,
            ...grant.requestInit(),
          });
          return { value: provision };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          return { warning: `Failed to refresh model config: ${message}` };
        }
      },
    );
    return value === undefined ? result : { ...result, provision: value };
  }

  login(
    providerName?: string,
    options: KimiOAuthLoginOptions = {},
  ): Promise<KimiOAuthLoginResult & { provision: ManagedKimiCodeProvisionResult }> {
    return this.account.withLoginGrant(providerName, options, async (grant) => ({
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
