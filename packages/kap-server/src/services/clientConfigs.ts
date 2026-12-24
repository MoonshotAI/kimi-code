import { IBootstrapService, IOAuthService, type Scope } from '@moonshot-ai/agent-core-v2';
import { KIMI_REGION_PROFILES } from '@moonshot-ai/kimi-code-account';
import {
  CLIENT_CONFIG_REGISTRY,
  fetchClientConfigs,
  isRegisteredClientConfig as isProductClientConfig,
  type ClientConfigQuery,
  type RegisteredClientConfigName,
} from '@moonshot-ai/kimi-code-product/client-configs/node';

import { FEEDBACK_FORM_CONFIG_NAME, feedbackFormSchema } from '../protocol/feedback-reasons';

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

  function baseUrl(): string {
    const override = (
      bootstrap.getEnv('KIMI_CODE_BASE_URL') ?? process.env['KIMI_CODE_BASE_URL']
    )?.trim();
    const base =
      override !== undefined && override.length > 0
        ? override
        : KIMI_REGION_PROFILES[auth.getRegion()].baseUrl;
    return base.replace(/\/+$/, '');
  }

  async function getMany(names: readonly string[]): Promise<Record<string, unknown>> {
    const result: Record<string, unknown> = Object.fromEntries(names.map((name) => [name, undefined]));
    const registered = [...new Set(names)].filter(isRegisteredClientConfig);
    if (registered.length === 0) return result;
    const queries: ClientConfigQuery[] = registered.map((name) =>
      name === FEEDBACK_FORM_CONFIG_NAME
        ? { name, schema: feedbackFormSchema }
        : { name, schema: CLIENT_CONFIG_REGISTRY[name].schema },
    );
    const response = await fetchClientConfigs(baseUrl(), queries);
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
