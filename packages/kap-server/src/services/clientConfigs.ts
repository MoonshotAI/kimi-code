import { IBootstrapService, IOAuthService, type Scope } from '@moonshot-ai/agent-core-v2';
import {
  CLIENT_CONFIG_REGISTRY,
  ClientConfigClient,
  isRegisteredClientConfig as isProductClientConfig,
  type ClientConfigQuery,
  type RegisteredClientConfigName,
} from '@moonshot-ai/kimi-code-product/client-configs/node';

import { FEEDBACK_FORM_CONFIG_NAME, feedbackFormSchema } from '../protocol/feedback-reasons';

export {
  EFFORT_SWITCH_CONFIG_NAME,
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
} from '@moonshot-ai/kimi-code-product/client-configs/node';

export function isRegisteredClientConfig(name: string): boolean {
  return isProductClientConfig(name) || name === FEEDBACK_FORM_CONFIG_NAME;
}

export interface ClientConfigsService {
  get(name: string): Promise<unknown>;
  getMany(names: readonly string[]): Promise<Record<string, unknown>>;
}

export function createClientConfigsService(core: Scope): ClientConfigsService {
  const bootstrap = core.accessor.get(IBootstrapService);
  const auth = core.accessor.get(IOAuthService);
  const client = new ClientConfigClient({
    region: () => auth.getRegion(),
    baseUrlOverride: () => {
      const value = (
        bootstrap.getEnv('KIMI_CODE_BASE_URL') ?? process.env['KIMI_CODE_BASE_URL']
      )?.trim();
      return value === undefined || value.length === 0 ? undefined : value;
    },
    cacheDir: () => undefined,
  });

  async function getMany(names: readonly string[]): Promise<Record<string, unknown>> {
    const result: Record<string, unknown> = Object.fromEntries(names.map((name) => [name, undefined]));
    const registered = [...new Set(names)].filter(isRegisteredClientConfig);
    if (registered.length === 0) return result;
    const queries: ClientConfigQuery[] = registered.map((name) => {
      if (name === FEEDBACK_FORM_CONFIG_NAME) {
        return { name, schema: feedbackFormSchema, cache: 'none' };
      }
      const definition: Omit<ClientConfigQuery, 'name' | 'cache'> =
        CLIENT_CONFIG_REGISTRY[name as RegisteredClientConfigName];
      return { name, ...definition, cache: 'none' };
    });
    const values = await client.getMany(queries);
    registered.forEach((name, index) => {
      result[name] = values[index];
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
