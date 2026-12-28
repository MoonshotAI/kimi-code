import { IBootstrapService, IOAuthService, type Scope } from '@moonshot-ai/agent-core-v2';
import { abortable } from '@moonshot-ai/agent-core-v2/_base/utils/abort';
import { resolveManagedKimiCodeAuth } from '@moonshot-ai/agent-core-v2/app/kimiCodeClientConfig/kimiCodeClientConfigService';
import { IProviderCatalogService } from '@moonshot-ai/agent-core-v2/features/providerCatalog/catalog/providerCatalogService';
import { kimiRegionProfile } from '@moonshot-ai/agent-core-v2/features/serviceRegion/profile';
import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-account';
import {
  CLIENT_CONFIG_SCHEMAS,
  requestClientConfigs,
  isRegisteredClientConfig as isProductClientConfig,
  resolveClientConfigsBaseUrl,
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

  function anonymousBaseUrl(): string {
    return resolveClientConfigsBaseUrl(
      kimiRegionProfile(auth.getRegion()).baseUrl,
      bootstrap.getEnv('KIMI_CODE_BASE_URL') ?? process.env['KIMI_CODE_BASE_URL'],
    );
  }

  async function getMany(names: readonly string[]): Promise<Record<string, unknown>> {
    const result: Record<string, unknown> = Object.fromEntries(names.map((name) => [name, undefined]));
    const registered = [...new Set(names)].filter(isRegisteredClientConfig);
    if (registered.length === 0) return result;
    const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const managed = resolveManagedKimiCodeAuth({ bootstrap, oauth: auth, providers });
    const tokenProvider = managed && auth.resolveTokenProvider(KIMI_CODE_PROVIDER_NAME, managed.oauthRef);
    const token = tokenProvider
      ? await abortable(tokenProvider.getAccessToken(), signal).catch(() => undefined)
      : undefined;
    const response = await requestClientConfigs(managed?.baseUrl ?? anonymousBaseUrl(), registered, {
      accessToken: token?.trim() ? token : undefined,
      headers: bootstrap.args.requestHeaders,
      signal,
      timeoutMs: FETCH_TIMEOUT_MS,
    });
    if (!response.ok) return result;
    for (const name of registered) {
      const raw = response.configs[name];
      if (raw === undefined) continue;
      const schema = name === FEEDBACK_FORM_CONFIG_NAME ? feedbackFormSchema : CLIENT_CONFIG_SCHEMAS[name];
      const parsed = schema.safeParse(raw);
      if (parsed.success) result[name] = parsed.data;
    }
    return result;
  }

  return {
    async get(name) {
      return (await getMany([name]))[name];
    },
    getMany,
  };
}
