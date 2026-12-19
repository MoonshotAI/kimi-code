import { gte, lt, valid } from 'semver';
import { z } from 'zod';

import { createDecorator, type ServiceIdentifier } from '#/_base/di/instantiation';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';

export const MODEL_SYSTEM_PROMPT_CONFIG_NAME = 'model_system_prompt';
export const MODEL_SYSTEM_PROMPT_MAX_LENGTH = 64 * 1024;
export const MODEL_SYSTEM_PROMPT_FETCH_TIMEOUT_MS = 5_000;

const ruleSchema = z.object({
  platform: z.string(),
  models: z.array(z.string()),
  min_version: z.string().optional(),
  max_version: z.string().optional(),
  system_prompt: z
    .string()
    .max(MODEL_SYSTEM_PROMPT_MAX_LENGTH)
    .refine((value) => value.trim().length > 0),
});

type ModelSystemPromptRule = z.infer<typeof ruleSchema>;

export const modelSystemPromptConfigSchema = z.object({
  version: z.number().int().optional().catch(undefined),
  rules: z
    .array(z.unknown())
    .catch([])
    .transform((rules) =>
      rules.flatMap((rule) => {
        const parsed = ruleSchema.safeParse(rule);
        return parsed.success ? [parsed.data] : [];
      }),
    ),
});

export type ModelSystemPromptConfig = z.infer<typeof modelSystemPromptConfigSchema>;

const responseSchema = z.object({
  name: z.literal(MODEL_SYSTEM_PROMPT_CONFIG_NAME),
  config: modelSystemPromptConfigSchema,
});

export type ModelSystemPromptFetchOutcome =
  | { readonly kind: 'success'; readonly config: ModelSystemPromptConfig }
  | { readonly kind: 'http_error' | 'timeout' | 'network_error' | 'invalid_schema' };

export interface ModelSystemPrompt {
  readonly systemPrompt: string;
  readonly configVersion: number | undefined;
}

export interface IModelSystemPromptService {
  readonly _serviceBrand: undefined;
  readonly enabled: boolean;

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
  bound: string | undefined,
  version: string,
  compare: (current: string, bound: string) => boolean,
): boolean {
  if (bound === undefined || bound.length === 0) return true;
  const target = valid(bound);
  const current = valid(version);
  return target !== null && current !== null && compare(current, target);
}

export async function fetchModelSystemPromptConfig(options: {
  readonly baseUrl: string;
  readonly accessToken: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal: AbortSignal;
  readonly fetchImpl?: typeof fetch;
}): Promise<ModelSystemPromptFetchOutcome> {
  let response: Response;
  try {
    response = await (options.fetchImpl ?? fetch)(
      `${options.baseUrl.replace(/\/+$/, '')}/client_configs`,
      {
        method: 'POST',
        headers: {
          ...options.headers,
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${options.accessToken}`,
        },
        body: JSON.stringify({ name: MODEL_SYSTEM_PROMPT_CONFIG_NAME }),
        signal: options.signal,
      },
    );
  } catch (error) {
    return { kind: error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'network_error' };
  }
  if (!response.ok) return { kind: 'http_error' };
  try {
    const parsed = responseSchema.safeParse(await response.json());
    return parsed.success ? { kind: 'success', config: parsed.data.config } : { kind: 'invalid_schema' };
  } catch {
    return { kind: 'invalid_schema' };
  }
}
