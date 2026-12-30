import { registerConfigSection } from '#/app/config/configSectionContributions';

import { PromptPredictionConfigSchema } from './promptPredictionConfig';

export { PromptPredictionConfigSchema, type PromptPredictionConfig } from './promptPredictionConfig';

export const PROMPT_PREDICTION_SECTION = 'promptPrediction';

registerConfigSection(PROMPT_PREDICTION_SECTION, PromptPredictionConfigSchema, {
  defaultValue: { enabled: true },
});
