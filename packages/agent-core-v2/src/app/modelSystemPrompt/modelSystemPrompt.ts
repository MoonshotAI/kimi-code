import { gte, lt, valid } from 'semver';
import { z } from 'zod';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';

export const MODEL_SYSTEM_PROMPT_CONFIG_NAME = 'model_system_prompt';
export const MODEL_SYSTEM_PROMPT_MAX_LENGTH = 64 * 1024;

const ruleSchema = z.object({
  platform: z.string(),
  models: z.array(z.string()),
  min_version: z.string().nullish(),
  max_version: z.string().nullish(),
  system_prompt: z
    .string()
    .max(MODEL_SYSTEM_PROMPT_MAX_LENGTH)
    .refine((value) => value.trim().length > 0),
});

type ModelSystemPromptRule = z.infer<typeof ruleSchema>;

export function createModelSystemPromptConfigSchema(onSkippedRules?: (count: number) => void) {
  return z.object({
    version: z.number().int().optional().catch(undefined),
    rules: z.array(z.unknown()).transform((rules) => {
      const validRules: ModelSystemPromptRule[] = [];
      for (const rule of rules) {
        const parsed = ruleSchema.safeParse(rule);
        if (parsed.success) validRules.push(parsed.data);
      }
      const skipped = rules.length - validRules.length;
      if (skipped > 0) onSkippedRules?.(skipped);
      return validRules;
    }),
  });
}

export const modelSystemPromptConfigSchema = createModelSystemPromptConfigSchema();

export type ModelSystemPromptConfig = z.infer<typeof modelSystemPromptConfigSchema>;

export interface ModelSystemPrompt {
  readonly systemPrompt: string;
  readonly configVersion: number | undefined;
}

export interface IModelSystemPromptService {
  readonly _serviceBrand: undefined;

  resolveForModel(model: Model): Promise<ModelSystemPrompt | undefined>;
}

export const IModelSystemPromptService: ServiceIdentifier<IModelSystemPromptService> =
  createDecorator<IModelSystemPromptService>('modelSystemPromptService');

export function matchModelSystemPromptRule(
  config: ModelSystemPromptConfig,
  target: { readonly platform: string; readonly version: string; readonly model: string },
): ModelSystemPromptRule | undefined {
  return config.rules.find(
    (rule) =>
      rule.platform === target.platform &&
      rule.models.some((pattern) =>
        pattern.endsWith('*')
          ? target.model.startsWith(pattern.slice(0, -1))
          : pattern === target.model,
      ) &&
      meetsVersion(rule.min_version, target.version, gte) &&
      meetsVersion(rule.max_version, target.version, lt),
  );
}

function meetsVersion(
  bound: string | null | undefined,
  version: string,
  compare: (current: string, bound: string) => boolean,
): boolean {
  if (bound === undefined || bound === null || bound.length === 0) return true;
  const target = valid(bound);
  const current = valid(version);
  return target !== null && current !== null && compare(current, target);
}
