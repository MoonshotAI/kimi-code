import { extractText } from '@moonshot-ai/core/llm/message';
import { credentialRecovery } from '@moonshot-ai/core/llm/policy/credentials';
import { createLlmRequesterExecution } from '@moonshot-ai/core/llm/policy/policy';
import { createPolicyRegistry } from '@moonshot-ai/core/llm/policy/registry';
import { estimateTokens } from '@moonshot-ai/core/llm/tokens';
import type { FullLoopLlmRequester } from '@moonshot-ai/core/loop/request';

import { IInstantiationService, type ServiceIdentifier } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { createDeadlineAbortSignal } from '#/_base/utils/abort';
import { IAgentLoopService } from '#/agent/loop/loop';
import { TurnStarted } from '#/agent/loop/turnEvents';
import { runOperationRequest } from '#/agent/loop/operationRequest';
import { IAgentModeMutexService } from '#/agent/modeMutex/modeMutex';
import { IAgentProfileService } from '#/agent/profile/profile';
import {
  ProfileBind,
  ToolsResetActiveTools,
  ToolsSetActiveTools,
} from '#/agent/profile/profileOps';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { TOOLS_SECTION } from '#/agent/toolPolicy/configSection';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import {
  IAgentToolRegistryService,
  type ToolRegistration,
} from '#/agent/toolRegistry/toolRegistry';
import { IConfigService } from '#/app/config/config';
import { IEventBus } from '#/app/event/eventBus';
import { IAgentGoalService } from '#/features/goal/goalService';
import { IAgentPlanService } from '#/features/plan/plan';
import { IAgentSpecService } from '#/features/spec/spec';
import {
  ChatProviderError,
  CONTEXT_OVERFLOW_ERROR_CODE,
  isAbortError,
} from '#/provider-catalog/errors';
import type { Model } from '#/provider-catalog/model/catalog';
import { resolveMaxOutputTokens } from '#/provider-catalog/model/completion-budget';
import { IProviderCatalogService } from '#/provider-catalog/providerCatalogService';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionUsageService } from '#/session/usage/sessionUsage';
import type { ToolUpdate } from '#/tool/toolContract';
import type { ThinkingEffort } from '#human/llm/thinking';
import { usageFromCore, type TokenUsage } from '#human/llm/usage';

import {
  ADVISOR_BUDGET_SAFETY_DENOMINATOR,
  ADVISOR_BUDGET_SAFETY_NUMERATOR,
  ADVISOR_CALL_TIMEOUT_MS,
  ADVISOR_ELAPSED_REVEAL_MS,
  ADVISOR_LIMIT_HINT_MS,
  ADVISOR_MAX_OUTPUT_RESERVE_NO_THINKING,
  ADVISOR_MAX_OUTPUT_RESERVE_WITH_THINKING,
  ADVISOR_SECTION,
  ADVISOR_SYSTEM_PROMPT,
  ADVISOR_TOOL_NAME,
  type AdvisorConfig,
  type AdvisorConsultInput,
  type AdvisorConsultResult,
  type IAdvisorService,
} from './advisor';
import { AdvisorTool } from './advisorTool';
import { serializeAdvisorTranscript } from './advisorTranscript';

const ASK_USER_TOOL_NAME = 'AskUserQuestion';
const ADVISOR_MAX_RETRY_ATTEMPTS = 3;
const UNAVAILABLE_TEXT =
  'The advisor model selected for this session is currently unavailable. Continue with your own judgement.';
const OVERFLOW_TEXT =
  'The conversation exceeds the advisor model context window, so no advice was returned this time. Continue with your own judgement.';
const TIMED_OUT_TEXT =
  'The advisor did not answer in time, so this consultation was stopped. Continue with your own judgement.';
const STEERED_TEXT =
  'The user sent a new message, so this advisor consultation was interrupted. Read the new message and decide whether to consult the advisor again.';
const CANCELLED_TEXT = 'Cancelled.';
const TRUNCATED_NOTE = "\n\n[The advice was cut off at the advisor model's output limit.]";
const MAX_REASON_LENGTH = 200;

export class AgentAdvisorService extends Disposable implements IAdvisorService {
  declare readonly _serviceBrand: undefined;

  private readonly advisorTool = new AdvisorTool(this);
  private toolRegistration: ToolRegistration | undefined;

  constructor(
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentProfileService private readonly profile: IAgentProfileService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @IProviderCatalogService private readonly providerCatalog: IProviderCatalogService,
    @IAgentLoopService private readonly loopService: IAgentLoopService,
    @ISessionUsageService private readonly sessionUsage: ISessionUsageService,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IConfigService private readonly config: IConfigService,
    @IEventBus eventBus: IEventBus,
    @ILogService private readonly logger: ILogService,
    @IInstantiationService private readonly instantiation: IInstantiationService,
  ) {
    super();
    this._register(
      this.config.onDidSectionChange(({ domain }) => {
        if (domain === ADVISOR_SECTION || domain === TOOLS_SECTION) {
          this.syncRegistration();
        }
      }),
    );
    this._register(
      this.providerCatalog.onChanged(() => {
        this.syncRegistration();
      }),
    );
    this._register(
      eventBus.subscribe(ProfileBind, (event) => {
        if (event.agentId !== this.scopeContext.agentId) return;
        this.syncRegistration();
      }),
    );
    this._register(
      eventBus.subscribe(ToolsSetActiveTools, (event) => {
        if (event.agentId !== this.scopeContext.agentId) return;
        this.syncRegistration();
      }),
    );
    this._register(
      eventBus.subscribe(ToolsResetActiveTools, (event) => {
        if (event.agentId !== this.scopeContext.agentId) return;
        this.syncRegistration();
      }),
    );
    this._register(
      eventBus.subscribe(TurnStarted, (event) => {
        if (event.agentId !== this.scopeContext.agentId) return;
        this.syncRegistration();
      }),
    );
    this.syncRegistration();
  }

  override dispose(): void {
    this.toolRegistration?.dispose();
    this.toolRegistration = undefined;
    super.dispose();
  }

  isActive(): boolean {
    const alias = this.currentModelAlias();
    if (alias === undefined) return false;
    if (!this.isAgentAllowed()) return false;
    if (!this.toolPolicy.isToolActive(ADVISOR_TOOL_NAME, 'builtin')) return false;
    return this.providerCatalog.lookup(alias) !== undefined;
  }

  currentModelAlias(): string | undefined {
    const cfg = this.config.get<AdvisorConfig>(ADVISOR_SECTION);
    if (cfg?.enabled !== true) return undefined;
    const alias = cfg.model?.trim();
    return alias === undefined || alias.length === 0 ? undefined : alias;
  }

  async consult(input: AdvisorConsultInput): Promise<AdvisorConsultResult> {
    const startedAtMs = Date.now();
    const alias = this.currentModelAlias();
    if (alias === undefined) {
      return {
        outcome: 'model_unavailable',
        text: UNAVAILABLE_TEXT,
        durationMs: 0,
      };
    }
    const resolved = this.resolveAdvisorModel(alias);
    if (resolved === undefined) {
      return {
        outcome: 'model_unavailable',
        text: UNAVAILABLE_TEXT,
        modelAlias: alias,
        durationMs: Math.max(0, Date.now() - startedAtMs),
      };
    }

    const preview = this.loopService.previewRequestContent();
    const canAskUser =
      preview.tools.some((tool) => tool.name === ASK_USER_TOOL_NAME) &&
      this.toolPolicy.isToolActive(ASK_USER_TOOL_NAME, 'builtin');
    const sessionContext = await this.buildSessionContextSummary();
    const maxOutputTokens = resolveMaxOutputTokens({
      maxOutputSize: resolved.model.maxOutputSize,
    });
    const budgetMaxTokens = this.transcriptBudgetTokens(
      resolved.model,
      maxOutputTokens,
      resolved.effort,
    );
    const transcript = serializeAdvisorTranscript(
      {
        systemPrompt: preview.systemPrompt,
        messages: preview.messages,
        canAskUser,
        sessionContext,
      },
      {
        budget: budgetMaxTokens > 0 ? { maxTokens: budgetMaxTokens } : undefined,
      },
    );

    const cfg = this.config.get<AdvisorConfig>(ADVISOR_SECTION);
    const timeoutMs = cfg?.timeoutMs ?? ADVISOR_CALL_TIMEOUT_MS;
    const sources: AbortSignal[] = [input.signal];
    if (input.steerSignal !== undefined) sources.push(input.steerSignal);
    const deadline = createDeadlineAbortSignal(AbortSignal.any(sources), timeoutMs);
    const stopProgress = this.startProgressUpdates(startedAtMs, timeoutMs, alias, input.onUpdate);

    const policy = createPolicyRegistry();
    const removeCredentialRecovery = policy.addRecovery(credentialRecovery);

    try {
      const requester = resolved.requester.with({
        policy: policy.asPolicy(),
      }) as FullLoopLlmRequester;
      const outcome = await runOperationRequest(
        requester,
        {
          messages: [{ role: 'user', content: transcript.content }],
          profile: { systemPrompt: ADVISOR_SYSTEM_PROMPT, tools: [] },
          maxOutputTokens,
          attributes: { kind: 'advisor' },
          retry: { maxAttemptsPerStep: ADVISOR_MAX_RETRY_ATTEMPTS },
        },
        { signal: deadline.signal },
      );

      const normalizedUsage = usageFromCore(outcome.usage);
      await this.recordUsage(resolved.model.id, input.turnId, normalizedUsage);

      const advice = extractText(outcome.message).trim();
      const durationMs = Math.max(0, Date.now() - startedAtMs);
      if (advice.length === 0) {
        const reason =
          outcome.finish?.finishReason === 'truncated'
            ? 'the advisor model used its output limit before writing advice (try a lower advisor effort)'
            : 'the advisor model returned an empty response';
        return {
          outcome: 'provider_error',
          text: providerFailureText(reason),
          modelAlias: alias,
          durationMs,
          omittedMessages: transcript.omittedMessages,
        };
      }

      const truncated = outcome.finish?.finishReason === 'truncated';
      return {
        outcome: truncated ? 'truncated' : 'advice',
        text: truncated ? `${advice}${TRUNCATED_NOTE}` : advice,
        modelAlias: alias,
        durationMs,
        inputTokens:
          normalizedUsage === undefined
            ? undefined
            : normalizedUsage.inputOther +
              normalizedUsage.inputCacheRead +
              normalizedUsage.inputCacheCreation,
        outputTokens: normalizedUsage?.output,
        omittedMessages: transcript.omittedMessages,
      };
    } catch (error) {
      const durationMs = Math.max(0, Date.now() - startedAtMs);
      if (input.steerSignal?.aborted && !input.signal.aborted) {
        return {
          outcome: 'steered',
          text: STEERED_TEXT,
          modelAlias: alias,
          durationMs,
        };
      }
      if (deadline.timedOut() && !input.signal.aborted) {
        return {
          outcome: 'timed_out',
          text: TIMED_OUT_TEXT,
          modelAlias: alias,
          durationMs,
        };
      }
      if (input.signal.aborted || isAbortError(error)) {
        return {
          outcome: 'cancelled',
          text: CANCELLED_TEXT,
          modelAlias: alias,
          durationMs,
        };
      }
      if (error instanceof ChatProviderError && error.code === CONTEXT_OVERFLOW_ERROR_CODE) {
        return {
          outcome: 'context_overflow',
          text: OVERFLOW_TEXT,
          modelAlias: alias,
          durationMs,
        };
      }
      return {
        outcome: 'provider_error',
        text: providerFailureText(shortReason(error)),
        modelAlias: alias,
        durationMs,
      };
    } finally {
      stopProgress();
      deadline.clear();
      removeCredentialRecovery();
    }
  }

  private tryGetService<T>(id: ServiceIdentifier<T>): T | undefined {
    try {
      return this.instantiation.invokeFunction((accessor) => accessor.get(id));
    } catch {
      return undefined;
    }
  }

  private async buildSessionContextSummary(): Promise<string | undefined> {
    const lines: string[] = [];
    const activeModes = this.tryGetService(IAgentModeMutexService)?.activeModes() ?? [];
    if (activeModes.length > 0) {
      lines.push(`Active modes: ${activeModes.join(', ')}`);
    }
    try {
      const plan = await this.tryGetService(IAgentPlanService)?.status();
      if (plan !== undefined && plan !== null) {
        const planSummary = plan.content.trim().length > 0 ? 'non-empty' : 'empty';
        lines.push(`Active plan: ${plan.id} (${plan.path ?? 'in-memory'}, ${planSummary})`);
      }
    } catch {}
    try {
      const spec = await this.tryGetService(IAgentSpecService)?.status();
      if (spec !== undefined && spec !== null) {
        const missing = spec.missing.length > 0 ? spec.missing.join(', ') : 'none';
        lines.push(`Active spec: ${spec.id} (stage=${spec.stage}, dir=${spec.dir}, missing=${missing})`);
      }
    } catch {}
    try {
      const goal = this.tryGetService(IAgentGoalService)?.getGoal().goal;
      if (goal !== undefined && goal !== null) {
        const tokenCap = goal.budget.tokenBudget === null ? 'unlimited' : String(goal.budget.tokenBudget);
        const turnCap = goal.budget.turnBudget === null ? 'unlimited' : String(goal.budget.turnBudget);
        lines.push(
          `Goal (${goal.status}): ${goal.objective} [tokens ${goal.budget.inputTokensUsed + goal.budget.outputTokensUsed}/${tokenCap}, turns ${goal.turnsUsed}/${turnCap}]`,
        );
      }
    } catch {}
    return lines.length > 0 ? lines.join('\n') : undefined;
  }

  private syncRegistration(): void {
    this.syncAdvisorToolActivation();
    const active = this.isActive();
    if (active && this.toolRegistration === undefined) {
      this.toolRegistration = this.toolRegistry.register(this.advisorTool, {
        source: 'builtin',
        disclosure: 'inline',
      });
      return;
    }
    if (!active && this.toolRegistration !== undefined) {
      this.toolRegistration.dispose();
      this.toolRegistration = undefined;
    }
  }

  private syncAdvisorToolActivation(): void {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID) return;
    const alias = this.currentModelAlias();
    const available = alias !== undefined && this.providerCatalog.lookup(alias) !== undefined;
    if (available) {
      this.profile.addActiveTool(ADVISOR_TOOL_NAME);
      this.loopService.addActiveTool(ADVISOR_TOOL_NAME);
    } else {
      this.profile.removeActiveTool(ADVISOR_TOOL_NAME);
      this.loopService.removeActiveTool(ADVISOR_TOOL_NAME);
    }
  }

  private isAgentAllowed(): boolean {
    if (this.scopeContext.agentId === MAIN_AGENT_ID) return true;
    const activeTools = this.profile.data().activeToolNames;
    return activeTools?.includes(ADVISOR_TOOL_NAME) === true;
  }

  private resolveAdvisorModel(
    alias: string,
  ):
    | {
        readonly model: Model;
        readonly requester: FullLoopLlmRequester;
        readonly effort: ThinkingEffort | undefined;
      }
    | undefined {
    try {
      const model = this.providerCatalog.get(alias);
      const cfg = this.config.get<AdvisorConfig>(ADVISOR_SECTION);
      const effort = resolveEffortForModel(cfg?.effort, model, this.logger);
      const execution = createLlmRequesterExecution();
      const requester = this.providerCatalog.createRequester(
        model,
        {
          model: {
            cacheKey: `${this.sessionContext.sessionId}:advisor`,
            thinking: effort === undefined ? undefined : { effort },
          },
        },
        execution,
      );
      return { model, requester: requester as FullLoopLlmRequester, effort };
    } catch (error) {
      this.logger.warn('advisor model resolution failed', {
        alias,
        error: shortReason(error),
      });
      return undefined;
    }
  }

  private transcriptBudgetTokens(
    model: Model,
    maxOutputTokens: number | 'none' | undefined,
    effort: ThinkingEffort | undefined,
  ): number {
    const contextLimit = model.spec.maxInputSize ?? model.spec.maxContextSize;
    if (contextLimit === undefined || contextLimit <= 0) return 0;
    const reserveCap =
      effort === undefined || effort === 'off'
        ? ADVISOR_MAX_OUTPUT_RESERVE_NO_THINKING
        : ADVISOR_MAX_OUTPUT_RESERVE_WITH_THINKING;
    const outputReserve =
      typeof maxOutputTokens === 'number' ? Math.min(maxOutputTokens, reserveCap) : reserveCap;
    const systemTokens = estimateTokens(ADVISOR_SYSTEM_PROMPT);
    const raw = Math.max(0, contextLimit - outputReserve - systemTokens);
    return Math.floor((raw * ADVISOR_BUDGET_SAFETY_NUMERATOR) / ADVISOR_BUDGET_SAFETY_DENOMINATOR);
  }

  private async recordUsage(
    modelId: string,
    turnId: number,
    usage: TokenUsage | undefined,
  ): Promise<void> {
    if (usage === undefined) return;
    try {
      await this.sessionUsage.record(this.scopeContext.agentContext, modelId, usage, {
        type: 'operation',
        turnId,
        requestKind: 'advisor',
      });
    } catch (error) {
      this.logger.warn('advisor usage recording failed', { error: shortReason(error) });
    }
  }

  private startProgressUpdates(
    startedAtMs: number,
    timeoutMs: number,
    alias: string,
    onUpdate?: (update: ToolUpdate) => void,
  ): () => void {
    if (onUpdate === undefined) return () => {};
    onUpdate({ kind: 'status', text: `Consulting advisor (${alias})...`, replace: true });
    let revealed = false;
    let hinted = false;
    const interval = setInterval(() => {
      const elapsedMs = Date.now() - startedAtMs;
      if (!revealed && elapsedMs >= ADVISOR_ELAPSED_REVEAL_MS) {
        revealed = true;
      }
      if (!revealed) return;
      const elapsedSec = Math.round(elapsedMs / 1000);
      if (!hinted && elapsedMs >= ADVISOR_LIMIT_HINT_MS) {
        hinted = true;
      }
      const timeoutSec = Math.round(timeoutMs / 1000);
      const text = hinted
        ? `Consulting advisor (${elapsedSec}s / ${timeoutSec}s limit)...`
        : `Consulting advisor (${elapsedSec}s)...`;
      onUpdate({ kind: 'status', text, replace: true });
    }, 5_000);
    interval.unref?.();
    return () => {
      clearInterval(interval);
    };
  }
}

function normalizeEffort(value: string | undefined): ThinkingEffort | undefined {
  const trimmed = value?.trim().toLowerCase();
  if (trimmed === undefined || trimmed.length === 0) return undefined;
  return trimmed as ThinkingEffort;
}

function resolveEffortForModel(
  configured: string | undefined,
  model: Model,
  logger: ILogService,
): ThinkingEffort | undefined {
  const normalized = normalizeEffort(configured);
  if (model.spec.capability?.thinking === false) {
    if (normalized !== undefined && normalized !== 'off') {
      logger.warn('advisor model does not support thinking; ignoring effort', {
        model: model.id,
        effort: normalized,
      });
    }
    return undefined;
  }
  const defaultEffort = normalizeEffort(model.spec.thinking?.defaultEffort);
  if (normalized === undefined) return defaultEffort;
  if (normalized === 'off' || normalized === 'on') return normalized;
  const supported =
    model.spec.thinking?.supportEfforts
      ?.map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.length > 0) ?? [];
  if (supported.length > 0 && !supported.includes(normalized)) {
    logger.warn('advisor effort is not supported by model; falling back to default', {
      model: model.id,
      effort: normalized,
      supportedEfforts: supported,
    });
    return defaultEffort;
  }
  return normalized;
}

function providerFailureText(reason: string): string {
  return `The advisor returned no advice (${reason}). Continue with your own judgement.`;
}

function shortReason(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const firstLine = text
    .split(/\r?\n/u)
    .find((line) => line.trim().length > 0)
    ?.trim();
  if (firstLine === undefined || firstLine.length === 0) return 'the request failed';
  return firstLine.length > MAX_REASON_LENGTH
    ? `${firstLine.slice(0, MAX_REASON_LENGTH - 1)}…`
    : firstLine;
}
