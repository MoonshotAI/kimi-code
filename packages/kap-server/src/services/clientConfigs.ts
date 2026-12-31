import type { Scope } from '@moonshot-ai/agent-core-v2';
import { IKimiCodeClientConfigService } from '@moonshot-ai/agent-core-v2/features/systemPrompt/clientConfig/kimiCodeClientConfig';
import {
  CLIENT_CONFIG_SCHEMAS,
  isRegisteredClientConfig as isProductClientConfig,
  type RegisteredClientConfigName,
} from '@moonshot-ai/kimi-code-product/client-configs/common';

import { FEEDBACK_FORM_CONFIG_NAME, feedbackFormSchema } from '../protocol/feedback-reasons';

export {
  EFFORT_SWITCH_CONFIG_NAME,
  MODEL_SWITCH_CONFIRM_CONFIG_NAME,
} from '@moonshot-ai/kimi-code-product/client-configs/common';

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
  const clientConfigs = core.accessor.get(IKimiCodeClientConfigService);

  async function getMany(names: readonly string[]): Promise<Record<string, unknown>> {
    const result: Record<string, unknown> = Object.fromEntries(names.map((name) => [name, undefined]));
    const registered = [...new Set(names)].filter(isRegisteredClientConfig);
    if (registered.length === 0) return result;
    const response = await clientConfigs.fetch(registered);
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
