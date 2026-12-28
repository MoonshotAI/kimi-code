import { IBootstrapService, IOAuthService, type Scope } from '@moonshot-ai/agent-core-v2';
import { abortable } from '@moonshot-ai/agent-core-v2/_base/utils/abort';
import { resolveManagedKimiCodeAuth } from '@moonshot-ai/agent-core-v2/app/kimiCodeClientConfig/kimiCodeClientConfigService';
import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/providerCatalogService';
import { kimiRegionProfile } from '@moonshot-ai/agent-core-v2/features/serviceRegion/profile';
import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-account';
import {
  CLIENT_CONFIG_SCHEMAS,
  fetchClientConfigs,
  isRegisteredClientConfig as isProductClientConfig,
  resolveClientConfigsBaseUrl,
  type ClientConfigQuery,
  type RegisteredClientConfigName,
} from '@moonshot-ai/kimi-code-product/client-configs/node';

import { FEEDBACK_FORM_CONFIG_NAME, feedbackFormSchema } from '../protocol/feedback-reasons';

const FETCH_TIMEOUT_MS = 5000;

export {
  EFFORT_SWITCH_CONFIG_NAME,
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
} from '@moonshot-ai/kimi-code-product/client-configs/node';

export function isRegisteredClientConfig(
  name: string,
): name is RegisteredClientConfigName | typeof FEEDBACK_FORM_CONFIG_NAME {
  return isProductClientConfig(name) || name === FEEDBACK_FORM_CONFIG_NAME;
}

export interface ClientConfigsService {
  get(name: string): Promise<unknown>;
  getMany(names: readonly string[]): Promise<Record<string, unknown>>;
}

export function createClientConfigsService(core: Scope): ClientConfigsService {
  const bootstrap = core.accessor.get(IBootstrapService);
  const auth = core.accessor.get(IOAuthService);
  const providers = core.accessor.get(IProviderCatalogService);

  function baseUrl(): string {
    return resolveClientConfigsBaseUrl(
      kimiRegionProfile(auth.getRegion()).baseUrl,
      bootstrap.getEnv('KIMI_CODE_BASE_URL') ?? process.env['KIMI_CODE_BASE_URL'],
    );
  }

  async function resolveAccessToken(signal: AbortSignal): Promise<string | undefined> {
    const managed = resolveManagedKimiCodeAuth({ bootstrap, oauth: auth, providers });
    if (managed === undefined) return undefined;
    const tokenProvider = auth.resolveTokenProvider(KIMI_CODE_PROVIDER_NAME, managed.oauthRef);
    if (tokenProvider === undefined) return undefined;
    const token = await abortable(tokenProvider.getAccessToken(), signal).catch(() => undefined);
    return token !== undefined && token.trim().length > 0 ? token : undefined;
  }

  async function getMany(names: readonly string[]): Promise<Record<string, unknown>> {
    const result: Record<string, unknown> = Object.fromEntries(names.map((name) => [name, undefined]));
    const registered = [...new Set(names)].filter(isRegisteredClientConfig);
    if (registered.length === 0) return result;
    const queries: ClientConfigQuery[] = registered.map((name) =>
      name === FEEDBACK_FORM_CONFIG_NAME
        ? { name, schema: feedbackFormSchema }
        : { name, schema: CLIENT_CONFIG_SCHEMAS[name] },
    );
    const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const response = await fetchClientConfigs(baseUrl(), queries, {
      accessToken: await resolveAccessToken(signal),
      headers: bootstrap.args.requestHeaders,
      signal,
      timeoutMs: FETCH_TIMEOUT_MS,
    });
    if (!response.ok) return result;
    registered.forEach((name, index) => {
      result[name] = response.values[index];
    });
    return result;
  }

  return {
    async get(name) {
      return (await getMany([name]))[name];
    },
    getMany,
  };
}
