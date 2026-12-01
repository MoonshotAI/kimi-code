import {
  apiKeyEnvMissingMessage,
  KIMI_CODE_PROVIDER_NAME,
  kimiCodeBaseUrl,
  type BearerTokenProvider,
} from '@moonshot-ai/kimi-code-oauth';

import { Error2 } from '#/_base/errors/errors';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import type { WebSearchProvider } from '#/agent/tools/web-search/web-search';
import { IAgentIdentity } from '#/app/agentIdentity/agentIdentity';
import { IOAuthService } from '#/app/auth/auth';
import { IConfigService } from '#/app/config/config';
import { LifecycleScope } from '#/app/scopes';
import { CONFIG_INVALID_ERROR_CODE } from '#/llm-adapter/contract/errors';
import { IModelService, type ModelRecord } from '#/llm-adapter/model/model';
import {
  resolveActiveModelProvider,
  resolveModelAuthMaterial,
} from '#/llm-adapter/model/model-auth';
import type { ResolvedModelAuthMaterial } from '#/llm-adapter/model/model.types';
import { IProviderService, type ProviderConfig } from '#/llm-adapter/provider/provider';
import { isOAuthCatalogVendor } from '#/llm-adapter/provider/provider-definition';

import { SERVICES_SECTION, type ServicesConfig } from '../configSection';
import { matchesDomainFilter } from './providers/fusion';
import { LocalWebSearchProvider } from './providers/local-web-search';
import { MoonshotWebSearchProvider } from './providers/moonshot-web-search';
import { IWebSearchProviderService } from './webSearch';

export class WebSearchProviderService implements IWebSearchProviderService {
  declare readonly _serviceBrand: undefined;

  private local: LocalWebSearchProvider | undefined;

  constructor(
    @IProviderService private readonly providers: IProviderService,
    @IOAuthService private readonly oauth: IOAuthService,
    @IConfigService private readonly config: IConfigService,
    @IAgentIdentity private readonly identity: IAgentIdentity,
    @IModelService private readonly models: IModelService,
  ) {}

  getWebSearchProvider(modelAlias?: string): WebSearchProvider | undefined {
    const candidates: WebSearchProvider[] = [];
    const search = this.configuredSearch();
    if (search !== undefined && search.oauth === undefined) {
      candidates.push(this.buildServicesSearchProvider(search));
    } else {
      const model = this.fromModelProvider(modelAlias);
      if (model !== undefined) candidates.push(model);
      if (search !== undefined) {
        candidates.push(this.buildServicesSearchProvider(search));
      } else {
        let managed: WebSearchProvider | undefined;
        try {
          managed = this.fromManagedOAuth();
        } catch {
          managed = undefined;
        }
        if (managed !== undefined) candidates.push(managed);
      }
    }
    candidates.push(this.localProvider());
    return createFailoverWebSearchProvider(candidates);
  }

  hasWebSearchProvider(_modelAlias?: string): boolean {
    return true;
  }

  private localProvider(): WebSearchProvider {
    this.local ??= new LocalWebSearchProvider();
    return this.local;
  }

  private configuredSearch(): (ServicesConfig['moonshotSearch'] & { baseUrl: string }) | undefined {
    const search = this.config.get<ServicesConfig>(SERVICES_SECTION)?.moonshotSearch;
    if (search?.baseUrl === undefined) return undefined;
    return search as ServicesConfig['moonshotSearch'] & { baseUrl: string };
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
      this.models,
      this.providers,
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
    const auth = resolveModelAuthMaterial({ modelId, model, provider, providerName });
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
    const provider = this.providers.get(KIMI_CODE_PROVIDER_NAME);
    if (
      provider === undefined ||
      !isOAuthCatalogVendor(provider.type) ||
      provider.oauth === undefined
    ) {
      return undefined;
    }
    const tokenProvider = this.oauth.resolveTokenProvider(KIMI_CODE_PROVIDER_NAME, provider.oauth);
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
      defaultHeaders: { ...this.identity.current().requestHeaders },
      customHeaders: provider.customHeaders,
    });
  }
}

function nonEmptyString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed.length === 0 ? undefined : trimmed;
}

export function createFailoverWebSearchProvider(
  candidates: readonly WebSearchProvider[],
): WebSearchProvider {
  return {
    async search(query, options) {
      const scopedVertical =
        options?.scope === 'academic' ||
        options?.scope === 'code' ||
        options?.scope === 'reference' ||
        options?.scope === 'package';
      const ordered = scopedVertical
        ? [...candidates].sort((a, b) => {
            const aLocal = a instanceof LocalWebSearchProvider ? 0 : 1;
            const bLocal = b instanceof LocalWebSearchProvider ? 0 : 1;
            return aLocal - bLocal;
          })
        : candidates;
      let lastError: unknown = new Error('no search provider configured');
      let sawError = false;
      for (const candidate of ordered) {
        try {
          const rawResults = await candidate.search(query, options);
          const results =
            options?.domains !== undefined && options.domains.length > 0
              ? rawResults.filter((item) => matchesDomainFilter(item.url, options.domains ?? []))
              : rawResults;
          const sliced = options?.limit !== undefined ? results.slice(0, options.limit) : results;
          if (sliced.length > 0) return sliced;
        } catch (error) {
          if (options?.signal?.aborted) throw error;
          sawError = true;
          lastError = error;
        }
      }
      if (!sawError) return [];
      throw lastError;
    },
  };
}

registerScopedService(
  LifecycleScope.App,
  IWebSearchProviderService,
  WebSearchProviderService,
  ScopeActivation.OnScopeCreated,
  'auth',
);
