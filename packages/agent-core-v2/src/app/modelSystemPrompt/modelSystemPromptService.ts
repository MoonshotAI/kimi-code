import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-account';

import { Disposable } from '#/_base/di/lifecycle';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import {
  IKimiCodeClientConfigService,
  type KimiCodeClientConfig,
} from '#/app/kimiCodeClientConfig/kimiCodeClientConfig';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';

import { cloudInstructionsEnabled } from './configSection';
import {
  IModelSystemPromptService,
  matchModelSystemPromptRule,
  MODEL_SYSTEM_PROMPT_CONFIG_NAME,
  type ModelSystemPrompt,
  type ModelSystemPromptConfig,
  modelSystemPromptConfigSchema,
} from './modelSystemPrompt';

export class ModelSystemPromptService extends Disposable implements IModelSystemPromptService {
  declare readonly _serviceBrand: undefined;

  private readonly rules: KimiCodeClientConfig<ModelSystemPromptConfig>;

  constructor(
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IConfigService config: IConfigService,
    @IKimiCodeClientConfigService clientConfigs: IKimiCodeClientConfigService,
  ) {
    super();
    this.rules = this._register(
      clientConfigs.track({
        name: MODEL_SYSTEM_PROMPT_CONFIG_NAME,
        schema: modelSystemPromptConfigSchema,
        enabled: () => cloudInstructionsEnabled(config),
      }),
    );
  }

  async resolveForModel(model: Model): Promise<ModelSystemPrompt | undefined> {
    if (model.providerName !== KIMI_CODE_PROVIDER_NAME) return undefined;
    const config = await this.rules.get();
    if (config === undefined) return undefined;
    const { platform, version } = this.bootstrap.clientIdentity;
    const rule = matchModelSystemPromptRule(config, { platform, version, model: model.spec.name });
    return rule === undefined
      ? undefined
      : { systemPrompt: rule.system_prompt, configVersion: config.version };
  }
}
