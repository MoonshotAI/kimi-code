import { z } from 'zod';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';

export const BUSINESS_SYSTEM_PROMPT_CONFIG_NAME = 'business_system_prompt';
export const BUSINESS_SYSTEM_PROMPT_MAX_LENGTH = 3_000;

/** A disabled or blank organization prompt parses to `undefined`. */
export const businessSystemPromptConfigSchema = z
  .object({
    enabled: z.boolean(),
    system_prompt: z.string().max(BUSINESS_SYSTEM_PROMPT_MAX_LENGTH),
  })
  .transform(({ enabled, system_prompt }) => {
    const prompt = system_prompt.trim();
    return enabled && prompt.length > 0 ? prompt : undefined;
  });

export interface IBusinessSystemPromptService {
  readonly _serviceBrand: undefined;

  captureForNewSession(): Promise<string | undefined>;
}

export const IBusinessSystemPromptService: ServiceIdentifier<IBusinessSystemPromptService> =
  createDecorator<IBusinessSystemPromptService>('businessSystemPromptService');
