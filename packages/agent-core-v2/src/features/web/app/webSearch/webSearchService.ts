import {
  KIMI_CODE_PROVIDER_NAME,
  kimiCodeBaseUrl,
  type BearerTokenProvider,
} from '@moonshot-ai/kimi-code-account';
import { apiKeyEnvMissingMessage } from '#/features/providerCatalog/config/provider-credential';
import { Error2 } from '#/_base/errors/errors';
import { defaultApiKeyCommandStore } from '#/features/providerCatalog/config/api-key-command';
import { IOAuthService } from '#/features/auth/auth';
import { IAgentIdentity } from '#/features/agentProfile/identity/agentIdentity';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { CONFIG_INVALID_ERROR_CODE } from '#/features/providerCatalog/catalog/errors';
import { type ModelRecord } from '#/features/providerCatalog/catalog/model/model';
import {
  resolveActiveModelProvider,
  resolveModelAuthMaterial,
} from '#/features/providerCatalog/catalog/model/model-auth';
import type { ResolvedModelAuthMaterial } from '#/features/providerCatalog/catalog/model/model.types';
import { type ProviderConfig } from '#/features/providerCatalog/catalog/provider/provider';
import { isOAuthCatalogVendor } from '#/features/providerCatalog/catalog/provider/provider-definition';

import { SERVICES_SECTION, type ServicesConfig } from '#/features/web/config/configSection';
import { MoonshotWebSearchProvider } from './providers/moonshot-web-search';
import type { WebSearchProvider } from '#/features/web/tools/web-search/web-search';
import { IWebSearchProviderService } from './webSearch';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

export class WebSearchProviderService implements IWebSearchProviderService {
  declare readonly _serviceBrand: undefined;

  constructor(
    @IProviderCatalogService private readonly providerCatalog: IProviderCatalogService,
    @IOAuthService private readonly oauth: IOAuthService,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IConfigService private readonly config: IConfigService,
    @IAgentIdentity private readonly identity: IAgentIdentity,
  ) {}

  getWebSearchProvider(modelAlias?: string): WebSearchProvider | undefined {
    const search = this.configuredSearch();
    if (search !== undefined && search.oauth === undefined) {
      return this.buildServicesSearchProvider(search);
    }
    return (
      this.fromModelProvider(modelAlias) ??
      (search === undefined ? undefined : this.buildServicesSearchProvider(search)) ??
      this.fromManagedOAuth()
    );
  }

  hasWebSearchProvider(modelAlias?: string): boolean {
    const search = this.configuredSearch();
    if (search !== undefined && search.oauth === undefined) return true;
    if (this.modelSearchProvider(modelAlias) !== undefined) return true;
    return search !== undefined || this.managedTokenProvider() !== undefined;
  }

  private configuredSearch(): (ServicesConfig['moonshotSearch'] & { baseUrl: string }) | undefined {
    const search = this.config.get<ServicesConfig>(SERVICES_SECTION)?.moonshotSearch;
    const baseUrl = nonEmptyString(search?.baseUrl);
    return baseUrl === undefined ? undefined : { ...search, baseUrl };
  }

  private modelSearchProvider(modelAlias?: string):
    | {
        modelId: string;
        model: ModelRecord;
        providerName: string;
        provider: ProviderConfig;
        searchUrl: string;
      }
    | undefined {
    const resolved = resolveActiveModelProvider(
      modelAlias,
      this.providerCatalog,
      this.providerCatalog,
      this.config,
    );
    const searchUrl = nonEmptyString(resolved?.provider.searchUrl);
    if (resolved === undefined || searchUrl === undefined) return undefined;
    return { ...resolved, searchUrl };
  }

  private fromModelProvider(modelAlias?: string): WebSearchProvider | undefined {
    const resolved = this.modelSearchProvider(modelAlias);
    if (resolved === undefined) return undefined;
    const { modelId, model, providerName, provider, searchUrl } = resolved;
    const auth = resolveModelAuthMaterial({
      modelId,
      model,
      provider,
      providerName,
      registry: this.providerCatalog.getProviderRegistry(provider.registry),
    });
    return new MoonshotWebSearchProvider({
      baseUrl: searchUrl,
      tokenProvider: this.providerTokenProvider(providerName, auth),
      apiKey: auth.apiKey,
      defaultHeaders: { ...this.identity.current().requestHeaders },
      customHeaders: provider.customHeaders,
    });
  }

  private providerTokenProvider(
    providerName: string,
    auth: ResolvedModelAuthMaterial,
  ): BearerTokenProvider | undefined {
    if (auth.apiKeyCommand !== undefined) {
      const command = auth.apiKeyCommand;
      const store = defaultApiKeyCommandStore();
      return {
        getAccessToken: async (tokenOptions) => {
          const credential =
            tokenOptions?.force === true
              ? await store.refresh(command, { providerName })
              : await store.resolve(command, { providerName });
          return credential.apiKey;
        },
      };
    }
    if (auth.apiKeyEnv !== undefined) {
      const envName = auth.apiKeyEnv;
      return {
        getAccessToken: async () => {
          const apiKey = nonEmptyString(process.env[envName]);
          if (apiKey === undefined) {
            throw new Error2(
              CONFIG_INVALID_ERROR_CODE,
              apiKeyEnvMissingMessage(providerName, envName),
            );
          }
          return apiKey;
        },
      };
    }
    if (auth.oauth !== undefined) {
      return this.oauth.resolveTokenProvider(auth.oauthProviderKey ?? providerName, auth.oauth);
    }
    return undefined;
  }

  private managedTokenProvider():
    | { provider: ProviderConfig; tokenProvider: BearerTokenProvider }
    | undefined {
    const provider = this.providerCatalog.getProviderConfig(KIMI_CODE_PROVIDER_NAME);
    if (provider === undefined || !isOAuthCatalogVendor(provider.type) || provider.oauth === undefined) {
      return undefined;
    }
    const tokenProvider = this.oauth.resolveTokenProvider(
      KIMI_CODE_PROVIDER_NAME,
      provider.oauth,
    );
    if (tokenProvider === undefined) return undefined;
    return { provider, tokenProvider };
  }

  private buildServicesSearchProvider(
    search: ServicesConfig['moonshotSearch'] & { baseUrl: string },
  ): WebSearchProvider {
    const tokenProvider =
      search.oauth === undefined
        ? undefined
        : this.oauth.resolveTokenProvider(KIMI_CODE_PROVIDER_NAME, search.oauth);
    return new MoonshotWebSearchProvider({
      baseUrl: search.baseUrl,
      tokenProvider,
      apiKey: nonEmptyString(search.apiKey),
      defaultHeaders: { ...this.identity.current().requestHeaders },
      customHeaders: search.customHeaders,
    });
  }

  private fromManagedOAuth(): WebSearchProvider | undefined {
    const managed = this.managedTokenProvider();
    if (managed === undefined) return undefined;
    const { provider, tokenProvider } = managed;
    const baseUrl = `${(provider.baseUrl ?? kimiCodeBaseUrl()).replace(/\/+$/, '')}/search`;
    return new MoonshotWebSearchProvider({
      baseUrl,
      tokenProvider,
      defaultHeaders: { ...this.bootstrap.args.requestHeaders },
      customHeaders: provider.customHeaders,
    });
  }
}

function nonEmptyString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}

