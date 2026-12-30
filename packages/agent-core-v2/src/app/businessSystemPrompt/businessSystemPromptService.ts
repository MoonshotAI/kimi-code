import { Disposable } from '#/_base/di/lifecycle';
import {
  IKimiCodeClientConfigService,
  type KimiCodeClientConfig,
} from '#/app/kimiCodeClientConfig/kimiCodeClientConfig';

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
        minRefreshIntervalMs: 5 * 60_000,
        schema: businessSystemPromptConfigSchema,
        workspace: 'business',
      }),
    );
  }

  captureForNewSession(): Promise<string | undefined> {
    return this.prompt.get();
  }
}
