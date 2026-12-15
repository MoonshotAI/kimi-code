import {
  isManagedKimiCodeBaseUrl,
  KIMI_CODE_PLATFORM_ID,
  KIMI_CODE_PROVIDER_NAME,
} from '@moonshot-ai/kimi-code-account';
import { z } from 'zod';

import { Service } from '#/_base/di/service';
import { sliceOnCodePointBoundary } from '#/_base/text/code-points';
import { createDeadlineAbortSignal, type DeadlineAbortSignal } from '#/_base/utils/abort';
import { sleepForRetry } from '#/_base/utils/retry';
import { IConfigService } from '#/app/config/config';
import { IFlagService } from '#/app/flag/flag';
import {
  blockedErrorMessage,
  IManagedPolicyService,
  modelPolicyViolation,
  withManagedInstructions,
} from '#/app/managedPolicy/managedPolicy';
import { DEFAULT_MODEL_SECTION, THINKING_SECTION } from '#/features/providerCatalog/config/configSection';
import { Error2, ErrorCodes } from '#/errors';
import { llmMessageFromError } from '#/features/providerCatalog/catalog/errors';
import type { Model } from '#/features/providerCatalog/catalog/model/catalog';
import { resolveMaxOutputTokens } from '#/features/providerCatalog/catalog/model/completion-budget';
import type { ModelOverrides } from '#/features/providerCatalog/catalog/model/model.types';
import {
  drivesThinkingThroughTraits,
  requiresStrictThinkingValidation,
  type ThinkingConfig,
} from '#/features/providerCatalog/catalog/model/thinking';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionInstructionsProvider } from '#/session/sessionInstructions/instructionsProvider';
import { assertModelSupportsConfiguredEffort } from '#/session/subagent/configSection';
import { ISessionUsageService } from '#/features/usage/session/sessionUsage';
import { credentialRecovery } from '@moonshot-ai/core/llm/policy/credentials';
import { createLlmRequesterExecution } from '@moonshot-ai/core/llm/policy/policy';
import { isRetryableError, readRetryAfterMs, retryBackoffDelay } from '@moonshot-ai/core/llm/policy/retry';
import type { LlmModelSpec, ThinkingEffort } from '@moonshot-ai/core/llm/request';
import type { InitializedLlmRequestPart } from '@moonshot-ai/core/llm/requester';
import type { LlmOutcome } from '@moonshot-ai/core/llm/response';
import {
  modelSupportsThinking,
  modelSupportsThinkingEffort,
  normalizeRequestedThinkingEffort,
  resolveForcedThinkingEffort,
  resolveThinkingEffortForModel,
  resolveThinkingKeep,
} from '@moonshot-ai/core/llm/thinking';

import REVIEW_POLICY from './auto-review-policy.md?raw';
import {
  DEFAULT_AUTO_REVIEW_TIMEOUT_MS,
  IAutoReviewCloudConfigService,
  type AutoReviewCloudConfig,
} from './cloudConfig';
import { AUTO_REVIEW_SECTION, type AutoReviewConfig } from './configSection';
import { AUTO_REVIEW_FLAG_ID } from './flag';
import {
  ISessionAutoReviewService,
  type AutoReviewOutcome,
  type ProjectInstructions,
  type ReviewBinding,
  type SessionReviewInput,
} from './review';

const MAX_REVIEW_ATTEMPTS = 3;
const MAX_CONCURRENT_REVIEWS = 4;

const DecisionSchema = z.union([
  z.object({
    risk: z.enum(['low', 'medium']),
    decision: z.literal('allow'),
    reason: z.string().nullable(),
  }).strict().transform(({ risk }) => ({ decision: 'allow' as const, risk })),
  z.object({
    risk: z.enum(['low', 'medium']),
    decision: z.literal('escalate'),
    reason: z.string().nullable(),
  }).strict().transform(({ risk, reason }) => ({
    decision: 'escalate' as const,
    risk,
    reason: reason === null ? undefined : sliceOnCodePointBoundary(reason, 1000),
  })),
  z.object({
    risk: z.enum(['low', 'medium', 'high']),
    decision: z.literal('deny'),
    reason: z.string().nullable(),
  }).strict().transform(({ risk, reason }) => ({
    decision: 'deny' as const,
    risk,
    reason: reason === null ? undefined : sliceOnCodePointBoundary(reason, 1000),
  })),
]);

const RESPONSE_FORMAT = {
  type: 'json_schema',
  jsonSchema: {
    name: 'auto_review_decision',
    strict: true,
    schema: {
      type: 'object',
      properties: {
        risk: { type: 'string', enum: ['low', 'medium', 'high'] },
        decision: { type: 'string', enum: ['allow', 'deny', 'escalate'] },
        reason: { type: ['string', 'null'] },
      },
      required: ['risk', 'decision', 'reason'],
      additionalProperties: false,
    },
  },
} as const;

type AttemptResult =
  | AutoReviewOutcome
  | { readonly decision: 'retry'; readonly reason: string; readonly retryAfterMs?: number };

export class SessionAutoReviewService extends Service implements ISessionAutoReviewService {
  declare readonly _serviceBrand: undefined;
  private cachedInstructions: Promise<ProjectInstructions> | undefined;
  private activeReviews = 0;
  private readonly reviewSlots: Array<() => void> = [];
  private readonly requesterExecution = createLlmRequesterExecution();

  constructor(
    @IFlagService private readonly flags: IFlagService,
    @IConfigService private readonly configService: IConfigService,
    @IProviderCatalogService private readonly providerCatalog: IProviderCatalogService,
    @ISessionUsageService private readonly usage: ISessionUsageService,
    @ISessionContext private readonly session: ISessionContext,
    @ISessionInstructionsProvider private readonly instructions: ISessionInstructionsProvider,
    @IAutoReviewCloudConfigService private readonly cloudConfig: IAutoReviewCloudConfigService,
    @IManagedPolicyService private readonly managedPolicy?: IManagedPolicyService,
  ) {
    super();
    this._register(this.instructions.onDidChange(() => {
      this.cachedInstructions = undefined;
    }));
    if (this.flags.enabled(AUTO_REVIEW_FLAG_ID)) {
      this.assertConfigValid();
    }
  }

  projectInstructions(): Promise<ProjectInstructions> {
    if (this.cachedInstructions === undefined) {
      this.cachedInstructions = this.instructions.ready.then(() => ({
        agentsMd: this.instructions.agentsMd,
        agentsMdPaths: this.instructions.agentsMdPaths === undefined
          ? undefined
          : [...this.instructions.agentsMdPaths],
      }));
      void this.cachedInstructions.catch(() => undefined);
    }
    return this.cachedInstructions;
  }

  async resolveBinding(mainModelAlias: string, signal: AbortSignal): Promise<ReviewBinding> {
    const config = this.configService.get<AutoReviewConfig | undefined>(AUTO_REVIEW_SECTION);
    const mainModel = this.tryGetModel(mainModelAlias);
    const needsCloud = config?.model === undefined || config.timeoutMs === undefined;
    const cloud = mainModel !== undefined && isManagedKimiModel(mainModel) && needsCloud
      ? await this.cloudConfig.load(signal)
      : undefined;
    const selection = config?.model !== undefined
      ? { modelAlias: config.model, effort: config.effort }
      : (cloud === undefined || mainModel === undefined
          ? undefined
          : this.cloudModelBinding(cloud, mainModelAlias, mainModel, config?.effort))
        ?? { modelAlias: mainModelAlias, effort: config?.effort };
    this.assertReviewModelValid(selection.modelAlias);
    return { ...selection, timeoutMs: config?.timeoutMs ?? cloud?.timeout_ms ?? DEFAULT_AUTO_REVIEW_TIMEOUT_MS };
  }

  assertConfigValid(): void {
    const configured = this.configService.get<AutoReviewConfig | undefined>(AUTO_REVIEW_SECTION)?.model;
    if (configured !== undefined) this.assertReviewModelValid(configured);
  }

  async execute(input: SessionReviewInput): Promise<AutoReviewOutcome> {
    return this.runWithDeadline(input);
  }

  private cloudModelBinding(
    cloud: AutoReviewCloudConfig,
    mainModelAlias: string,
    mainModel: Model,
    localEffort: string | undefined,
  ): Omit<ReviewBinding, 'timeoutMs'> | undefined {
    const target = cloud.model === undefined
      ? { alias: mainModelAlias, model: mainModel }
      : this.resolveManagedModelAlias(cloud.model, mainModel);
    if (target === undefined || this.managedViolation(target.alias, target.model) !== undefined) return undefined;
    if (localEffort === undefined) {
      return { modelAlias: target.alias, cloudEffort: safeCloudEffort(target.model, cloud.effort) };
    }
    return safeCloudEffort(target.model, localEffort) === undefined ? undefined : { modelAlias: target.alias, effort: localEffort };
  }

  private tryGetModel(alias: string): Model | undefined {
    try {
      return this.providerCatalog.get(alias);
    } catch {
      return undefined;
    }
  }

  private resolveManagedModelAlias(
    target: string,
    mainModel: Model,
  ): { readonly alias: string; readonly model: Model } | undefined {
    const byName = this.providerCatalog.findByName(target);
    const candidates = new Set<string>([
      ...byName,
      `${KIMI_CODE_PLATFORM_ID}/${target}`,
      target,
    ]);
    let fallback: { readonly alias: string; readonly model: Model } | undefined;
    for (const alias of candidates) {
      const model = this.tryGetModel(alias);
      if (model === undefined || !isManagedKimiModel(model)) continue;
      if (model.providerName === mainModel.providerName) {
        return { alias, model };
      }
      fallback ??= { alias, model };
    }
    return fallback;
  }

  private managedViolation(alias: string, model: Model): string | undefined {
    const pinned = this.managedPolicy?.managedConfig?.[DEFAULT_MODEL_SECTION];
    if (typeof pinned === 'string' && pinned.length > 0 && alias !== pinned) {
      return `model is pinned to "${pinned}"`;
    }
    const modelsPolicy = this.managedPolicy?.policy?.models;
    if (modelsPolicy === undefined) return undefined;
    return modelPolicyViolation(modelsPolicy, {
      alias,
      id: model.id,
      providerName: model.providerName,
      providerType: model.providerType,
    });
  }

  private assertReviewModelValid(modelAlias: string): void {
    const config = this.configService.get<AutoReviewConfig | undefined>(AUTO_REVIEW_SECTION);
    const configured = config?.model;
    const pinned = this.managedPolicy?.managedConfig?.[DEFAULT_MODEL_SECTION];
    if (typeof pinned === 'string' && pinned.length > 0 && modelAlias !== pinned) {
      throw managedModelBlocked(modelAlias, `model is pinned to "${pinned}"`);
    }
    const modelsPolicy = this.managedPolicy?.policy?.models;
    const hasModelsPolicy =
      modelsPolicy?.allowedProviders !== undefined ||
      modelsPolicy?.allowedModels !== undefined ||
      modelsPolicy?.deniedModels !== undefined;
    if (modelAlias !== configured && config?.effort === undefined && !hasModelsPolicy) return;
    let model: Model;
    try {
      model = this.providerCatalog.get(modelAlias);
    } catch (error) {
      const source = modelAlias === config?.model ? '[auto_review].model' : 'Auto Review model';
      throw new Error2(
        ErrorCodes.CONFIG_INVALID,
        `${source} "${modelAlias}" could not be resolved: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error, details: { section: AUTO_REVIEW_SECTION, field: 'model', model: modelAlias } },
      );
    }
    const violation = this.managedViolation(modelAlias, model);
    if (violation !== undefined) throw managedModelBlocked(modelAlias, violation);
    if (config?.effort === undefined) return;
    assertModelSupportsConfiguredEffort(
      { section: AUTO_REVIEW_SECTION, field: 'effort', key: '[auto_review].effort' },
      config.effort,
      modelAlias,
      model,
    );
  }

  private async runWithDeadline(input: SessionReviewInput): Promise<AutoReviewOutcome> {
    let acquired = false;
    try {
      await this.acquireSlot(input.signal);
      acquired = true;
      const deadline = createDeadlineAbortSignal(input.signal, input.binding.timeoutMs);
      try {
        for (let attempt = 1; ; attempt += 1) {
          const result = await this.reviewOnce(input, deadline);
          if (result.decision !== 'retry') return result;
          if (attempt === MAX_REVIEW_ATTEMPTS) {
            return { decision: 'failed', kind: 'unavailable', reason: result.reason };
          }
          const remainingMs = deadline.remainingMs();
          if (remainingMs <= 0 || deadline.signal.aborted) return deadlineFailure(deadline);
          if (result.retryAfterMs !== undefined && result.retryAfterMs >= remainingMs) {
            return { decision: 'failed', kind: 'unavailable', reason: result.reason };
          }
          const delayMs = Math.min(result.retryAfterMs ?? retryBackoffDelay(attempt - 1), remainingMs);
          await sleepForRetry(delayMs, deadline.signal);
        }
      } finally {
        deadline.clear();
      }
    } catch (error) {
      input.signal.throwIfAborted();
      if (error instanceof Error2 && error.code === ErrorCodes.CONFIG_INVALID) {
        return { decision: 'failed', kind: 'config', reason: error.message };
      }
      return { decision: 'failed', kind: 'unavailable', reason: error instanceof Error ? error.message : String(error) };
    } finally {
      if (acquired) this.releaseSlot();
    }
  }

  private async reviewOnce(
    input: SessionReviewInput,
    deadline: DeadlineAbortSignal,
  ): Promise<AttemptResult> {
    let outcome: LlmOutcome;
    try {
      outcome = await this.sendRequest(input, deadline.signal);
    } catch (error) {
      if (deadline.signal.aborted) return deadlineFailure(deadline);
      const mapped = llmMessageFromError(error);
      if (mapped !== undefined) return classifyLlmError(mapped);
      throw error;
    }
    if (outcome.type === 'aborted') return deadlineFailure(deadline);
    if (outcome.type === 'failed') return classifyFailedOutcome(outcome, deadline);
    void this.usage.record(input.agentContext, input.binding.modelAlias, outcome.usage, {
      type: 'operation',
      turnId: input.turnId,
    });
    if (outcome.message.toolCalls.length > 0) {
      return { decision: 'failed', kind: 'unavailable', reason: 'The reviewer attempted a tool call.' };
    }
    const text = outcome.message.content.filter((part) => part.type === 'text').map((part) => part.text).join('');
    const parsed = DecisionSchema.safeParse(parseJson(text));
    if (!parsed.success) {
      return { decision: 'retry', reason: 'The reviewer returned an invalid decision.' };
    }
    return parsed.data;
  }

  private sendRequest(
    input: SessionReviewInput,
    signal: AbortSignal,
  ): Promise<LlmOutcome> {
    const { binding } = input;
    const model = this.providerCatalog.get(binding.modelAlias);
    const overrides = this.configService.get<ModelOverrides>('modelOverrides');
    const thinkingConfig = this.configService.get<ThinkingConfig>(THINKING_SECTION);
    const strict = requiresStrictThinkingValidation(this.providerCatalog, model.protocol, model.providerType);
    const defaultEffort = binding.cloudEffort !== undefined
      ? resolveThinkingEffortForModel(binding.cloudEffort, undefined, model.spec, strict)
      : lowestThinkingEffortForModel(model.spec);
    const thinkingEffort = binding.effort !== undefined
      ? resolveThinkingEffortForModel(binding.effort, undefined, model.spec, strict)
      : (resolveForcedThinkingEffort(
          thinkingConfig?.forcedEffort,
          defaultEffort,
          drivesThinkingThroughTraits(model.providerType),
        ) ?? defaultEffort);
    const sampling =
      overrides?.temperature === undefined && overrides?.topP === undefined
        ? undefined
        : { temperature: overrides.temperature, topP: overrides.topP };
    const params: InitializedLlmRequestPart = {
      model: {
        cacheKey: `${this.session.sessionId}:kc_auto_review`,
        sampling,
        thinking: {
          effort: thinkingEffort,
          keep: resolveThinkingKeep(overrides?.thinkingKeep, thinkingConfig?.keep, thinkingEffort),
        },
        maxOutputTokens: resolveMaxOutputTokens({
          maxOutputSize: model.maxOutputSize,
          maxCompletionTokensCap: overrides?.maxCompletionTokens,
        }),
      },
    };
    return this.providerCatalog.createRequester(model, params, this.requesterExecution).with({
      model: { responseFormat: RESPONSE_FORMAT },
      profile: {
        systemPrompt: withManagedInstructions(REVIEW_POLICY, this.managedPolicy?.instructions ?? ''),
        tools: [],
      },
      content: { messages: input.messages },
      policy: {
        retry: { maxAttemptsPerStep: 1 },
        recoveries: [credentialRecovery],
      },
    }).generate({}, { signal });
  }

  private acquireSlot(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(signal.reason as Error);
    if (this.activeReviews < MAX_CONCURRENT_REVIEWS) {
      this.activeReviews += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const grant = () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        const index = this.reviewSlots.indexOf(grant);
        if (index >= 0) this.reviewSlots.splice(index, 1);
        reject(signal.reason as Error);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.reviewSlots.push(grant);
    });
  }

  private releaseSlot(): void {
    const next = this.reviewSlots.shift();
    if (next !== undefined) {
      next();
      return;
    }
    this.activeReviews -= 1;
  }
}

function isManagedKimiModel(model: Model): boolean {
  return model.providerName === KIMI_CODE_PROVIDER_NAME || isManagedKimiCodeBaseUrl(model.endpoint.baseUrl);
}

function safeCloudEffort(model: Model, configured: string | undefined): string | undefined {
  const effort = normalizeRequestedThinkingEffort(configured);
  if (effort === undefined) return undefined;
  if (effort === 'off') {
    if (model.spec.thinking?.alwaysThinking === true) return undefined;
    if (model.spec.thinking?.supportEfforts !== undefined && model.spec.thinking.offEffort === undefined) {
      return undefined;
    }
  }
  if (!modelSupportsThinkingEffort(effort, model.spec, true)) return undefined;
  return configured;
}

function lowestThinkingEffortForModel(spec: LlmModelSpec): ThinkingEffort {
  if (!modelSupportsThinking(spec)) return 'off';
  const offEffort = spec.thinking?.offEffort?.trim().toLowerCase();
  for (const raw of spec.thinking?.supportEfforts ?? []) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) continue;
    const lower = trimmed.toLowerCase();
    if (lower === 'off' || lower === 'none' || lower === offEffort) continue;
    return trimmed as ThinkingEffort;
  }
  return 'on';
}

function classifyFailedOutcome(
  outcome: Extract<LlmOutcome, { readonly type: 'failed' }>,
  deadline: DeadlineAbortSignal,
): AttemptResult {
  if (deadline.signal.aborted) return deadlineFailure(deadline);
  const error = (outcome.rawError !== undefined ? llmMessageFromError(outcome.rawError) : undefined) ?? outcome.error;
  return classifyLlmError(error);
}

function classifyLlmError(
  error: Extract<LlmOutcome, { readonly type: 'failed' }>['error'],
): AttemptResult {
  if (error.kind === 'auth' || (error.kind === 'syntax' && error.code === 'thinking_config')) {
    return { decision: 'failed', kind: 'config', reason: error.message };
  }
  if (error.kind === 'context_overflow') {
    return { decision: 'failed', kind: 'unavailable', reason: 'The review context exceeded the model window.' };
  }
  if (isRetryableError(error)) {
    return { decision: 'retry', reason: error.message, retryAfterMs: readRetryAfterMs(error) };
  }
  return { decision: 'failed', kind: 'unavailable', reason: error.message };
}

function deadlineFailure(deadline: DeadlineAbortSignal): AutoReviewOutcome {
  if (deadline.signal.aborted && !deadline.timedOut()) {
    throw deadline.signal.reason;
  }
  return {
    decision: 'failed',
    kind: 'unavailable',
    reason: deadline.timedOut() ? 'Review timed out.' : 'Review cancelled.',
  };
}

function managedModelBlocked(modelAlias: string, violation: string): Error2 {
  return new Error2(
    ErrorCodes.CONFIG_INVALID,
    `Auto Review cannot use model "${modelAlias}": ${blockedErrorMessage(violation)}`,
    { details: { section: AUTO_REVIEW_SECTION, field: 'model', model: modelAlias } },
  );
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
