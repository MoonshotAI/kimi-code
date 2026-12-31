import { Disposable } from '#/_base/di/lifecycle';
import {
  CLIENT_CONFIG_MIN_REFRESH_INTERVAL_MS,
  IKimiCodeClientConfigService,
  type KimiCodeClientConfig,
} from '#/features/systemPrompt/clientConfig/kimiCodeClientConfig';

import {
  BUSINESS_SYSTEM_PROMPT_CONFIG_NAME,
  businessSystemPromptConfigSchema,
  IBusinessSystemPromptService,
} from './businessSystemPrompt';

export class BusinessSystemPromptService
  extends Disposable
  implements IBusinessSystemPromptService
{
  declare readonly _serviceBrand: undefined;

  private readonly prompt: KimiCodeClientConfig<string | undefined>;

  constructor(@IKimiCodeClientConfigService clientConfigs: IKimiCodeClientConfigService) {
    super();
    this.prompt = this._register(
      clientConfigs.track({
        name: BUSINESS_SYSTEM_PROMPT_CONFIG_NAME,
        minRefreshIntervalMs: CLIENT_CONFIG_MIN_REFRESH_INTERVAL_MS,
        schema: businessSystemPromptConfigSchema,
        workspace: 'business',
      }),
    );
  }

  captureForNewSession(): Promise<string | undefined> {
    return this.prompt.get();
  }
}
