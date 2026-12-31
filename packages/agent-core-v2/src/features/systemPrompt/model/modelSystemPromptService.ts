import { KIMI_CODE_PROVIDER_NAME } from '@moonshot-ai/kimi-code-account';

import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import {
  CLIENT_CONFIG_MIN_REFRESH_INTERVAL_MS,
  IKimiCodeClientConfigService,
  type KimiCodeClientConfig,
} from '#/features/systemPrompt/clientConfig/kimiCodeClientConfig';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';

import { cloudInstructionsEnabled } from './configSection';
import {
  createModelSystemPromptConfigSchema,
  IModelSystemPromptService,
  matchModelSystemPromptRule,
  MODEL_SYSTEM_PROMPT_CONFIG_NAME,
  type ModelSystemPrompt,
  type ModelSystemPromptConfig,
} from './modelSystemPrompt';

export class ModelSystemPromptService extends Disposable implements IModelSystemPromptService {
  declare readonly _serviceBrand: undefined;

  private readonly rules: KimiCodeClientConfig<ModelSystemPromptConfig>;

  constructor(
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @IConfigService config: IConfigService,
    @IKimiCodeClientConfigService clientConfigs: IKimiCodeClientConfigService,
    @ILogService log: ILogService,
  ) {
    super();
    this.rules = this._register(
      clientConfigs.track({
        name: MODEL_SYSTEM_PROMPT_CONFIG_NAME,
        minRefreshIntervalMs: CLIENT_CONFIG_MIN_REFRESH_INTERVAL_MS,
        schema: createModelSystemPromptConfigSchema((count) => {
          log.warn('skipped invalid model_system_prompt rules', { count });
        }),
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
    if (rule === undefined) return undefined;
    return {
      systemPrompt: rule.system_prompt,
      toolDescriptions: rule.tool_descriptions,
      configVersion: config.version,
    };
  }
}
