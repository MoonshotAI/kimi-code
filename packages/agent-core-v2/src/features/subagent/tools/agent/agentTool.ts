import { type CollectionView } from '#/_base/di/collection';
import type { IAgentScopeHandle } from '#/_base/di/scope';
import { IInstantiationService } from '#/_base/di/instantiation';
import {
  isAbortError,
  isUserCancellation,
  userCancellationReason,
} from '#/_base/utils/abort';
import { sliceOnCodePointBoundary } from '#/_base/text/code-points';
import { Error2, ErrorCodes, isError2 } from '#/errors';
import { REPEAT_BREAKER_STOP_REASON } from '#/agent/toolDedupe/toolDedupe';
import type { AgentTaskInfo } from '#/features/task/agent/types';
import { textToolContent } from '@moonshot-ai/core/tool/tool-executor';
import type {
  ToolExecuteContext,
  ToolPrepareContext,
  ToolPreparation,
  ToolReturn,
  ToolStoppingContext,
  ToolView,
} from '@moonshot-ai/core/tool/types';
import { toInputJsonSchema } from '#/tool/input-schema';
import { matchesGlobRuleSubject } from '#/tool/rule-match';
import type { AgentToolContext, AgentToolFields } from '#/agent/toolExecutor/toolExecutor';
import {
  stopPreparedTool,
  failedToolReturn,
  syntheticToolFailure,
  textToolReturn,
  timedToolReturn,
  type AgentToolPrepared,
} from '#/agent/toolExecutor/toolPrepared';
import { resolveAgentTaskConfig } from '#/features/task/agent/configSection';
import type { ModelCapability } from '@moonshot-ai/core/llm/request';
import {
  isToolActive as evaluateToolActive,
  resolveActiveToolNames,
} from '#/agent/toolPolicy/evaluate';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { SELECT_TOOLS_TOOL_NAME } from '#/features/toolSelect/toolSelect';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentReadMediaModeService } from '#/agent/media/readMediaMode';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import {
  ToolAccesses,
  isMcpToolName,
} from '#/tool/toolContract';
import {
  AgentToolContribution,
  } from '#/agent/toolRegistry/toolContribution';
import { isToolAvailable } from '#/agent/toolActivation/toolAvailability';
import { IAgentToolRegistryService, type ToolReference } from '#/agent/toolRegistry/toolRegistry';
import { type AgentProfile } from '#/app/agentProfileCatalog/agentProfileCatalog';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import {
  subagentAllowlistFor,
  withoutDelegatingTargets,
} from '#/app/agentProfileCatalog/profile-shared';
import { ILogService } from '#/_base/log/log';
import { hasPinnedPermissionMode } from '#/features/tower/tower';
import { IConfigService } from '#/app/config/config';
import { IFlagService } from '#/app/flag/flag';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';
import { createAgentAwaitingClose } from '#/session/agentLifecycle/createAwaitingClose';
import {
  isSubagentMeta,
  labelsFromAgentMeta,
  subagentLabels,
  subagentParentAgentId,
  subagentProfileName,
} from '#/session/agentLifecycle/subagentMetadata';
import { type AgentMeta, ISessionMetadata } from '#/session/sessionMetadata/sessionMetadata';

import { emitAgentRunSpawned, mirrorAgentRun, SubagentStarted } from '#/features/subagent/session/mirrorAgentRun';
import { IEventDispatcher } from '#/state/eventDispatcher';
import { ISessionSubagentService } from '#/features/subagent/session/subagent';
import {
  formatSubagentTimeoutDescription,
  resolveSubagentModelPool,
  resolveSubagentTimeoutMs,
  type SubagentModelSource,
} from '#/features/subagent/session/configSection';
import {
  BACKGROUND_AGENT_UNAVAILABLE,
  DEFAULT_PROFILE_NAME,
  ISubagentTool,
  RESUME_WITH_MODEL_UNAVAILABLE,
  RESUME_WITH_TYPE_UNAVAILABLE,
  RESUMED_LABEL,
  SUBAGENT_STOPPED_MESSAGE,
  SubagentToolInputSchema,
  USER_INTERRUPTED_SUBAGENT_MESSAGE,
  type SubagentToolInput,
} from './agent';
import type { TokenUsage } from '@moonshot-ai/core/llm/usage';

export const PARTIAL_OUTPUT_NOTICE =
  '[partial output] The subagent did not finish this run. Below is the text it wrote before it ended; it is incomplete and unverified.';

export const NO_PARTIAL_OUTPUT =
  '[partial output] none — the subagent wrote no text in this run before it ended.';

export type SubagentHandle = {
  readonly agentId: string;
  readonly profileName: string;
  readonly parentToolCallId?: string;
  readonly model?: string;
  readonly modelSource?: SubagentModelSource;
  readonly thinkingEffort?: string;
  readonly completion: Promise<{
    readonly result: string;
    readonly usage?: TokenUsage;
    readonly stopReason?: string;
  }>;
  readonly partialOutput?: () => string;
};

interface SubagentStopContext {
  readonly reason: unknown;
  readonly abandon: (result?: ToolReturn) => void;
}

export interface SubagentPrepared extends AgentToolPrepared {
  stop?: (context: SubagentStopContext) => void;
}

import AGENT_BACKGROUND_DISABLED_DESCRIPTION from './agent-background-disabled.md?raw';
import AGENT_BACKGROUND_DESCRIPTION from './agent-background-enabled.md?raw';
import AGENT_DESCRIPTION_BASE from './agent.md?raw';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

const SUBAGENT_TOOL_PARAMETERS = toInputJsonSchema(SubagentToolInputSchema);
const READ_MEDIA_FILE_TOOL_NAME = 'ReadMediaFile';
const MCP_GLOB_MAGIC = /[*?[\]{}!@+()]/;

function isToolNamePattern(name: string): boolean {
  return isMcpToolName(name) && MCP_GLOB_MAGIC.test(name);
}

export class SubagentTool implements ISubagentTool {
  declare readonly _serviceBrand: undefined;
  readonly name: string = 'Agent';

  get parameters(): Record<string, unknown> {
    return SUBAGENT_TOOL_PARAMETERS;
  }

  private readonly callerAgentId: string;
  private readonly canRunInBackground: () => boolean;
  private catalogReady = false;
  private frozenCatalogProfiles: readonly AgentProfile[] | undefined;

  constructor(
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
    @ISessionSubagentService private readonly subagents: ISessionSubagentService,
    @ISessionAgentProfileCatalog private readonly catalog: ISessionAgentProfileCatalog,
    @IAgentScopeContext scopeContext: IAgentScopeContext,
    @IInstantiationService private readonly instantiationService: IInstantiationService,
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @IAgentLoopService private readonly loop: IAgentLoopService,
    @IProviderCatalogService private readonly modelCatalog: IProviderCatalogService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @IAgentPermissionModeService private readonly permissionMode: IAgentPermissionModeService,
    @ISessionMetadata private readonly sessionMetadata: ISessionMetadata,
    @ILogService private readonly log: ILogService,
    @IConfigService private readonly config: IConfigService,
    @IFlagService private readonly flags: IFlagService,
    @AgentToolContribution private readonly contributions: CollectionView<AgentToolContribution>,
    @IAgentReadMediaModeService private readonly readMediaMode: IAgentReadMediaModeService,
  ) {
    this.callerAgentId = scopeContext.agentId;
    this.canRunInBackground = () =>
      this.toolPolicy.isToolActive('TaskList') &&
      this.toolPolicy.isToolActive('TaskOutput') &&
      this.toolPolicy.isToolActive('TaskStop');
    void this.catalog.ready.then(() => {
      this.catalogReady = true;
    });
  }

  get description(): string {
    const backgroundDescription = this.canRunInBackground()
      ? AGENT_BACKGROUND_DESCRIPTION
      : AGENT_BACKGROUND_DISABLED_DESCRIPTION;
    let description = `${AGENT_DESCRIPTION_BASE}\n\n${backgroundDescription}`;
    const own = this.loop.data();
    const catalogProfiles = this.catalogProfiles();
    const allowlist = this.effectiveAllowlist(own);
    const profiles =
      allowlist === undefined
        ? catalogProfiles
        : catalogProfiles.filter((profile) => allowlist.includes(profile.name));
    const knownTools = this.availableToolReferences();
    const available = new Set(knownTools.map((ref) => ref.name));
    const typeLines = buildProfileDescriptions(
      profiles.map((profile) => ({
        ...profile,
        tools: profile.tools?.filter(
          (name) => isToolNamePattern(name) || available.has(name),
        ),
      })),
      knownTools,
      (profile, name, source) =>
        this.toolPolicy.isToolActiveForProfile(profile, name, source),
    );
    if (typeLines) {
      description += `\n\nAvailable agent types (pass via subagent_type):\n${typeLines}`;
    }
    return description;
  }

  invalidateProfileDescriptions(): void {
    this.frozenCatalogProfiles = undefined;
  }

  private catalogProfiles(): readonly AgentProfile[] {
    if (this.frozenCatalogProfiles !== undefined) return this.frozenCatalogProfiles;
    const profiles = this.catalog.list();
    if (this.catalogReady) this.frozenCatalogProfiles = profiles;
    return profiles;
  }

  private effectiveAllowlist(own: {
    readonly profileName?: string;
    readonly subagents?: readonly string[];
  }): readonly string[] | undefined {
    const allowlist = subagentAllowlistFor(this.catalog, own);
    if (allowlist === undefined || own.subagents !== undefined) return allowlist;
    return withoutDelegatingTargets(this.catalog, allowlist);
  }

  private availableToolReferences(): ToolReference[] {
    const refs = new Map(this.toolRegistry.listReferences().map((ref) => [ref.name, ref]));
    this.instantiationService.invokeFunction((accessor) => {
      for (const { options } of this.contributions.items) {
        if (refs.get(options.name)?.source === 'user') continue;
        if (isToolAvailable(options, accessor, this.environment)) {
          refs.set(options.name, { name: options.name, source: options.source ?? 'builtin' });
        } else {
          refs.delete(options.name);
        }
      }
    });
    if (refs.get(READ_MEDIA_FILE_TOOL_NAME)?.source !== 'user') {
      if (
        !this.readMediaMode.merged() &&
        this.anySubagentModelSupports((capabilities) => capabilities?.image_in === true || capabilities?.video_in === true)
      ) {
        refs.set(READ_MEDIA_FILE_TOOL_NAME, { name: READ_MEDIA_FILE_TOOL_NAME, source: 'builtin' });
      } else {
        refs.delete(READ_MEDIA_FILE_TOOL_NAME);
      }
    }
    if (
      !this.anySubagentModelSupports((capabilities) =>
        capabilities?.dynamically_loaded_tools === true && capabilities.tool_use === true,
      )
    ) {
      refs.delete(SELECT_TOOLS_TOOL_NAME);
    }
    return [...refs.values()];
  }

  private anySubagentModelSupports(
    supports: (capabilities: ModelCapability | undefined) => boolean,
  ): boolean {
    const pool = resolveSubagentModelPool(this.config, this.modelCatalog);
    const callerCandidate = pool === undefined || pool.followMain === true;
    if (callerCandidate && supports(this.loop.getModelCapabilities())) return true;
    if (pool === undefined) return false;
    for (const alias of Object.keys(pool.models)) {
      try {
        const capabilities = this.modelCatalog.get(alias).spec.capability;
        if (supports(capabilities)) return true;
      } catch {
      }
    }
    return false;
  }

  private parseSubagentInput(
    args: SubagentToolInput,
  ):
    | string
    | {
        readonly requestedProfileName: string | undefined;
        readonly resumeAgentId: string | undefined;
      } {
    const requestedProfileName = args.subagent_type?.length ? args.subagent_type : undefined;
    const resumeAgentId = args.resume?.trim() || undefined;
    if (resumeAgentId !== undefined && requestedProfileName !== undefined) {
      return RESUME_WITH_TYPE_UNAVAILABLE;
    }
    if (resumeAgentId !== undefined && args.model !== undefined) {
      return RESUME_WITH_MODEL_UNAVAILABLE;
    }
    return { requestedProfileName, resumeAgentId };
  }

  async prepare({ args }: ToolPrepareContext<SubagentToolInput>): Promise<ToolPreparation<SubagentPrepared>> {
    const parsed = this.parseSubagentInput(args);
    if (typeof parsed === 'string') {
      return syntheticToolFailure(parsed, { approvalRule: this.name });
    }
    const { requestedProfileName, resumeAgentId } = parsed;

    const profileNameForDisplay = resumeAgentId !== undefined
      ? (await this.resumeProfileName(resumeAgentId)) ?? RESUMED_LABEL
      : requestedProfileName ?? DEFAULT_PROFILE_NAME;
    const prefix = args.run_in_background === true ? 'Launching background' : 'Launching';
    return {
      type: 'execute',
      prepared: {
        description: `${prefix} ${profileNameForDisplay} agent: ${args.description}`,
        accesses: ToolAccesses.none(),
        display: {
          kind: 'agent_call',
          agent_name: profileNameForDisplay,
          prompt: args.prompt,
          background: args.run_in_background,
        },
        approvalRule: this.name,
        matchesRule: (ruleArgs) => matchesGlobRuleSubject(ruleArgs, profileNameForDisplay),
      },
    };
  }

  stopping(context: ToolStoppingContext<AgentToolFields, SubagentPrepared>): void {
    stopPreparedTool(context);
  }

  private async resumeProfileName(agentId: string): Promise<string | undefined> {
    const target = this.agentLifecycle.handleOf(agentId);
    if (target !== undefined) return target.accessor.get(IAgentLoopService).data().profileName;
    return subagentProfileName((await this.sessionMetadata.read()).agents?.[agentId]);
  }

  private async launch(
    args: SubagentToolInput,
    toolCallId: string,
    controller: AbortController,
  ): Promise<SubagentHandle> {
    const requester = this.agentLifecycle.handleOf(this.callerAgentId);
    if (requester === undefined) {
      throw new Error2(
        ErrorCodes.AGENT_NOT_FOUND,
        `Caller agent "${this.callerAgentId}" does not exist`,
        { details: { agentId: this.callerAgentId } },
      );
    }

    const resumeAgentId = args.resume?.trim();
    const isResume = resumeAgentId !== undefined && resumeAgentId.length > 0;

    let agentId: string;
    let profileName: string;
    let displayModel: string | undefined;
    let displayModelSource: SubagentModelSource | undefined;
    let promptText = args.prompt;
    if (isResume) {
      const target = await this.resolveResumeTarget(resumeAgentId, controller.signal);
      agentId = target.id;
      const resumed = target.accessor.get(IAgentLoopService).data();
      profileName = resumed.profileName ?? RESUMED_LABEL;
      displayModel = resumed.modelAlias;
    } else {
      const plan = await this.subagents.planSpawn({
        callerAgentId: this.callerAgentId,
        profileName: args.subagent_type,
        model: args.model,
      });
      const spawned = await this.subagents.spawn({
        callerAgentId: this.callerAgentId,
        plan,
        labels: subagentLabels(this.callerAgentId),
        prompt: args.prompt,
      });
      agentId = spawned.agentId;
      profileName = spawned.profileName;
      displayModel = spawned.model;
      displayModelSource = spawned.modelSource;
      promptText = spawned.promptText;
    }

    const target = this.agentLifecycle.handleOf(agentId);
    if (target === undefined) throw new Error(`Agent "${agentId}" does not exist`);
    const run = await this.subagents.run(
      target.accessor.get(IAgentScopeContext).agentContext,
      { kind: 'prompt', prompt: promptText },
      { signal: controller.signal },
    );
    const mirrored = mirrorAgentRun(requester, run, {
      profileName,
      prompt: promptText,
      signal: controller.signal,
      deferStarted: true,
      cancel: (reason) => {
        controller.abort(reason);
      },
    });
    return {
      agentId,
      profileName,
      parentToolCallId: toolCallId,
      model: displayModel,
      modelSource: displayModelSource,
      thinkingEffort: this.agentLifecycle.handleOf(agentId)
        ?.accessor.get(IAgentLoopService)
        .getEffectiveThinkingLevel(),
      completion: mirrored.then((r) => ({
        result: r.summary,
        usage: r.usage,
        stopReason: r.stopReason,
      })),
      partialOutput: run.partialOutput,
    };
  }

  private async resolveResumeTarget(
    agentId: string,
    signal: AbortSignal,
  ): Promise<IAgentScopeHandle> {
    const meta = (await this.sessionMetadata.read()).agents?.[agentId];
    const live = this.agentLifecycle.handleOf(agentId);
    if (meta === undefined && live === undefined) {
      throw new Error2(ErrorCodes.AGENT_NOT_FOUND, `Agent instance "${agentId}" does not exist`, {
        details: { agentId },
      });
    }
    if (meta === undefined || !isSubagentMeta(meta)) {
      throw new Error2(ErrorCodes.AGENT_NOT_A_SUBAGENT, `Agent instance "${agentId}" is not a subagent`, {
        details: { agentId },
      });
    }
    if (subagentParentAgentId(meta) !== this.callerAgentId) {
      throw new Error2(
        ErrorCodes.AGENT_NOT_OWNED,
        `Agent instance "${agentId}" does not belong to this parent agent`,
        { details: { agentId, callerAgentId: this.callerAgentId } },
      );
    }
    const target = live ?? (await this.rebuildSubagent(agentId, meta, signal));
    if (target.accessor.get(IAgentLoopService).snapshot().state === 'running') {
      throw new Error2(
        ErrorCodes.AGENT_ALREADY_RUNNING,
        `Agent instance "${agentId}" is already running and cannot run concurrently`,
        { details: { agentId } },
      );
    }
    return target;
  }

  private async rebuildSubagent(
    agentId: string,
    meta: AgentMeta,
    signal: AbortSignal,
  ): Promise<IAgentScopeHandle> {
    await createAgentAwaitingClose(
      this.agentLifecycle,
      { agentId, labels: labelsFromAgentMeta(meta), forkedFrom: meta.forkedFrom },
      signal,
    );
    const rebuilt = this.agentLifecycle.handleOf(agentId);
    if (rebuilt === undefined) {
      throw new Error2(ErrorCodes.AGENT_NOT_FOUND, `Agent instance "${agentId}" does not exist`, {
        details: { agentId },
      });
    }
    if (!hasPinnedPermissionMode(rebuilt.accessor.get(IAgentLoopService).data().profileName)) {
      rebuilt.accessor.get(IAgentPermissionModeService).setMode(this.permissionMode.mode);
    }
    this.log.info('subagent rebuilt for resume', { agentId, callerAgentId: this.callerAgentId });
    return rebuilt;
  }

  async execute(
    ctx: ToolExecuteContext<SubagentToolInput, AgentToolContext, AgentToolFields, SubagentPrepared>,
  ): Promise<ToolReturn> {
    const { args, call, signal, taskId, prepared } = ctx;
    const toolCallId = call.id;
    try {
      signal.throwIfAborted();
      const runInBackground = args.run_in_background === true;
      const parsed = this.parseSubagentInput(args);
      if (typeof parsed === 'string') return timedToolReturn(ctx, failedToolReturn(parsed));
      const { requestedProfileName, resumeAgentId } = parsed;

      const allowBackground = this.canRunInBackground();
      if (runInBackground && !allowBackground) {
        return timedToolReturn(ctx, failedToolReturn(BACKGROUND_AGENT_UNAVAILABLE));
      }
      const timeoutMs = resolveSubagentTimeoutMs(this.config);
      const controller = new AbortController();
      const abortBeforeRegister = (): void => {
        controller.abort(signal.reason);
      };
      signal.addEventListener('abort', abortBeforeRegister, { once: true });

      let handle: SubagentHandle;
      try {
        handle = await this.launch(args, toolCallId, controller);
      } catch (error) {
        signal.removeEventListener('abort', abortBeforeRegister);
        this.log.warn('subagent launch failed', {
          toolCallId,
          runInBackground,
          operation: resumeAgentId !== undefined ? 'resume' : 'spawn',
          subagentType: requestedProfileName ?? DEFAULT_PROFILE_NAME,
          resumeAgentId,
          error,
        });
        throw error;
      }

      let stopCode: string | undefined;
      const partialOutput = (): string => {
        const text = handle.partialOutput?.().trim() ?? '';
        return text.length === 0 ? '' : `${PARTIAL_OUTPUT_NOTICE}\n\n${text}`;
      };
      let writtenPartial: string | undefined;
      const writePartialOutput = (): void => {
        if (writtenPartial !== undefined) return;
        writtenPartial = partialOutput();
        if (writtenPartial.length > 0) ctx.write(writtenPartial);
      };
      ctx.onAbandon?.((reason) => {
        const why = errorMessage(reason);
        const text = writtenPartial ?? partialOutput();
        return {
          appendOutput: writtenPartial === undefined ? text : undefined,
          result: failedToolReturn(formatForegroundAgentFailure(
            handle,
            formatSubagentStoppedMessage(why),
            killedStopReason(why),
            text,
          )),
        };
      });
      let timedOut = false;
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      let forceHandle: ReturnType<typeof setTimeout> | undefined;
      const setFields = (status: 'running' | 'completed' | 'failed' | 'timed_out' | 'killed', stopReason?: string): void => {
        ctx.set({
          task: {
            kind: 'agent',
            description: args.description,
            agentId: handle.agentId,
            subagentType: handle.profileName,
            parentToolCallId: toolCallId,
            model: handle.model,
            thinkingEffort: handle.thinkingEffort,
            timeoutMs,
            timedOut: status === 'timed_out' || undefined,
            stopReason,
            stopCode,
          },
        });
      };
      signal.removeEventListener('abort', abortBeforeRegister);

      const requester = this.agentLifecycle.handleOf(this.callerAgentId);
      if (requester !== undefined) {
        emitAgentRunSpawned(requester, handle.agentId, {
          profileName: handle.profileName,
          parentToolCallId: toolCallId,
          description: args.description,
          runInBackground,
          model: handle.model,
          modelSource: handle.modelSource,
          taskId,
        });
        void requester.accessor
          .get(IEventDispatcher)
          ?.dispatch(new SubagentStarted({ subagentId: handle.agentId }));
      }

      ctx.onDetach(() => {
        signal.removeEventListener('abort', abortBeforeRegister);
        return {
          content: textToolContent(formatBackgroundAgentResult(taskId, handle, args.description, allowBackground, true)),
        };
      });
      setFields('running');
      if (runInBackground) {
        const startedText = formatBackgroundAgentResult(taskId, handle, args.description, allowBackground, false);
        ctx.detach(startedText, { content: textToolContent(startedText) });
      }
      let rejectDeadline: (error: Error) => void = () => {};
      const deadline =
        timeoutMs > 0
          ? new Promise<never>((_resolve, reject) => {
              rejectDeadline = reject;
            })
          : undefined;
      if (timeoutMs > 0) {
        timeoutHandle = setTimeout(() => {
          timedOut = true;
          controller.abort('Timed out');
          const graceMs = resolveAgentTaskConfig(this.config)?.killGracePeriodMs ?? 5_000;
          forceHandle = setTimeout(() => {
            writePartialOutput();
            rejectDeadline(new Error('Timed out'));
          }, graceMs);
          forceHandle.unref?.();
        }, timeoutMs);
        timeoutHandle.unref?.();
      }
      prepared.stop = ({ reason, abandon }) => {
        controller.abort(reason);
        const graceMs = resolveAgentTaskConfig(this.config)?.killGracePeriodMs ?? 5_000;
        forceHandle = setTimeout(() => {
          writePartialOutput();
          setFields('killed', typeof reason === 'string' ? reason : undefined);
          abandon();
        }, graceMs);
        forceHandle.unref?.();
      };
      let status: 'completed' | 'failed' | 'timed_out' | 'killed';
      let stopReason: string | undefined;
      const requestAbort = (): void => {
        controller.abort(signal.reason);
      };
      if (signal.aborted) requestAbort();
      else signal.addEventListener('abort', requestAbort, { once: true });
      try {
        const outcome =
          deadline === undefined
            ? await handle.completion
            : await Promise.race([handle.completion, deadline]);
        ctx.write(outcome.result);
        stopCode = outcome.stopReason;
        status = 'completed';
        stopReason = completedSettleReason(outcome.stopReason);
      } catch (error) {
        if (signal.aborted && (isAbortError(error) || error === signal.reason)) {
          writePartialOutput();
          status = 'killed';
          stopReason = errorMessage(signal.reason);
        } else {
          stopCode = stopCodeOf(error);
          writePartialOutput();
          status = 'failed';
          stopReason = error instanceof Error ? error.message : String(error);
        }
      } finally {
        signal.removeEventListener('abort', requestAbort);
        if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
        if (forceHandle !== undefined) clearTimeout(forceHandle);
      }
      if (timedOut) status = 'timed_out';
      setFields(status, stopReason);
      return timedToolReturn(ctx, this.formatForegroundResult(ctx, handle, timeoutMs, {
        kind: 'agent',
        taskId,
        description: args.description,
        status,
        stopReason,
        startedAt: 0,
        endedAt: null,
        agentId: handle.agentId,
        subagentType: handle.profileName,
        parentToolCallId: toolCallId,
        model: handle.model,
        thinkingEffort: handle.thinkingEffort,
        stopCode,
      }));
    } catch (error) {
      return timedToolReturn(ctx, failedToolReturn(`subagent error: ${launchErrorMessage(error, signal)}`));
    }
  }

  private formatForegroundResult(
    ctx: ToolView<AgentToolFields, SubagentPrepared>,
    handle: SubagentHandle,
    timeoutMs: number,
    info: AgentTaskInfo,
  ): ToolReturn {
    const output = ctx.output(Number.MAX_SAFE_INTEGER).preview;
    const stopCode = info.kind === 'agent' ? info.stopCode : undefined;
    if (info.status === 'completed') {
      return textToolReturn(formatForegroundAgentSuccess(handle, output, stopCode));
    }
    const message = info.status === 'timed_out'
      ? `Agent timed out after ${formatSubagentTimeoutDescription(timeoutMs)}.`
      : formatSubagentStoppedMessage(info.stopReason);
    return failedToolReturn(formatForegroundAgentFailure(
      handle,
      message,
      failureStopReason(info, stopCode),
      output,
    ));
  }
}

const REPEAT_BREAKER_SETTLE_REASON =
  'stopped by the repeat breaker after issuing the same tool call repeatedly; its output is a handoff, not a finished result';

function stopCodeOf(error: unknown): string | undefined {
  if (!isError2(error)) return undefined;
  if (error.code === ErrorCodes.AGENT_NO_FINAL_MESSAGE) {
    const stopReason = error.details?.['stopReason'];
    if (typeof stopReason === 'string') return stopReason;
  }
  return error.code;
}

function completedSettleReason(stopReason: string | undefined): string | undefined {
  return stopReason === REPEAT_BREAKER_STOP_REASON ? REPEAT_BREAKER_SETTLE_REASON : undefined;
}

type SubagentStopReason =
  | 'completed'
  | 'repeat_breaker'
  | 'max_tokens'
  | 'max_steps'
  | 'filtered'
  | 'provider_error'
  | 'no_final_message'
  | 'cancelled'
  | 'stopped'
  | 'timed_out'
  | 'error';

const REASON_MAX_CHARS = 2000;

const REPEAT_BREAKER_NOTICE =
  'notice: The subagent was stopped by the repeat breaker after issuing the same tool call repeatedly. The summary below is its handoff, not a finished result.';

function resumeHint(agentId: string, prompt: string): string {
  return `resume_hint: Continue with Agent(resume="${agentId}", prompt="${prompt}"). Use agent_id only; do not set subagent_type. The subagent retains its prior context; redo any unfinished tool call if its result was lost.`;
}

const RESUME_NEXT_STEP =
  'next_step: Resume to continue where it stopped, or take over the task yourself; if neither works, report the failure to the user.';

const NEXT_STEP_BY_REASON: Readonly<Record<SubagentStopReason, string | undefined>> = {
  completed: undefined,
  repeat_breaker:
    'next_step: The subagent was stuck on one tool call. If you resume it, change the instructions or supply the missing input; otherwise continue the work yourself.',
  cancelled: 'next_step: The user stopped this subagent. Do not restart it unless the user asks.',
  filtered:
    'next_step: Resuming is unlikely to help; rephrase or split the task before trying again.',
  max_tokens: RESUME_NEXT_STEP,
  max_steps: RESUME_NEXT_STEP,
  provider_error: RESUME_NEXT_STEP,
  no_final_message: RESUME_NEXT_STEP,
  stopped: RESUME_NEXT_STEP,
  timed_out: RESUME_NEXT_STEP,
  error: RESUME_NEXT_STEP,
};

const STOP_REASON_BY_CODE: Readonly<Record<string, SubagentStopReason>> = {
  [REPEAT_BREAKER_STOP_REASON]: 'repeat_breaker',
  [ErrorCodes.AGENT_MAX_TOKENS_EXCEEDED]: 'max_tokens',
  [ErrorCodes.LOOP_MAX_STEPS_EXCEEDED]: 'max_steps',
  [ErrorCodes.PROVIDER_FILTERED]: 'filtered',
  [ErrorCodes.PROVIDER_RATE_LIMIT]: 'provider_error',
  [ErrorCodes.PROVIDER_API_ERROR]: 'provider_error',
  [ErrorCodes.PROVIDER_OVERLOADED]: 'provider_error',
  [ErrorCodes.PROVIDER_CONNECTION_ERROR]: 'provider_error',
  [ErrorCodes.PROVIDER_AUTH_ERROR]: 'provider_error',
  [ErrorCodes.AGENT_NO_FINAL_MESSAGE]: 'no_final_message',
};

function nextStep(reason: SubagentStopReason): string | undefined {
  return NEXT_STEP_BY_REASON[reason];
}

function killedStopReason(reason: string | undefined): SubagentStopReason {
  return reason?.trim() === userCancellationReason().message ? 'cancelled' : 'stopped';
}

function failureStopReason(
  info: AgentTaskInfo | undefined,
  stopCode: string | undefined,
): SubagentStopReason {
  if (info?.status === 'timed_out') return 'timed_out';
  if (info?.status === 'killed') return killedStopReason(info.stopReason);
  if (stopCode === undefined) return 'error';
  return STOP_REASON_BY_CODE[stopCode] ?? 'error';
}

function truncateReason(reason: string): string {
  if (reason.length <= REASON_MAX_CHARS) return reason;
  return `${sliceOnCodePointBoundary(reason, REASON_MAX_CHARS)}… [truncated]`;
}


function buildProfileDescriptions(
  profiles: readonly AgentProfile[],
  tools: readonly ToolReference[],
  isToolActive: (
    profile: { readonly tools?: readonly string[]; readonly disallowedTools?: readonly string[] },
    name: string,
    source: ToolReference['source'],
  ) => boolean,
): string {
  return profiles
    .map((profile) => {
      const details = [profile.description, profile.whenToUse].filter(
        (part): part is string => part !== undefined && part.length > 0,
      );
      const header = details.length === 0 ? `- ${profile.name}` : `- ${profile.name}: ${details.join(' ')}`;
      const activeTools = resolveActiveToolNames(profile);
      const externallyRestricted = tools.some(
        (tool) =>
          evaluateToolActive(profile, tool.name, tool.source) &&
          !isToolActive(profile, tool.name, tool.source),
      );
      if (externallyRestricted || activeTools === undefined) {
        const effectiveTools = tools
          .filter((tool) => isToolActive(profile, tool.name, tool.source))
          .map((tool) => tool.name);
        if (effectiveTools.length === 0) {
          return `${header}\n  Tools: none`;
        }
        return `${header}\n  Tools: ${effectiveTools.join(', ')}`;
      }
      if (activeTools.length === 0) {
        return `${header}\n  Tools: none`;
      }
      return `${header}\n  Tools: ${activeTools.join(', ')}`;
    })
    .join('\n');
}

function formatBackgroundAgentResult(
  taskId: string,
  handle: SubagentHandle,
  description: string,
  allowBackground: boolean,
  detachedByUser: boolean,
): string {
  const nextStep = allowBackground
    ? `next_step: The completion arrives automatically in a later turn — do NOT wait, poll, or call TaskOutput on it; continue with other work or hand back to the user. (If you have nothing to do until it finishes, run such tasks in the foreground next time.)`
    : 'next_step: The completion arrives automatically in a later turn.';
  return [
    `task_id: ${taskId}`,
    'status: running',
    `agent_id: ${handle.agentId}`,
    `actual_subagent_type: ${handle.profileName}`,
    'automatic_notification: true',
    '',
    `description: ${description}`,
    '',
    detachedByUser ? `note: The user moved this subagent to the background.\n${nextStep}` : nextStep,
    `resume_hint: To continue or recover this same subagent later, call Agent(resume="${handle.agentId}", prompt="..."). The parameter is agent_id ("${handle.agentId}"), NOT task_id ("${taskId}") or source_id from a later <notification>. Recovery cases: a later <notification type="task.lost" | "task.failed" | "task.killed"> for this subagent — its conversation history is preserved across session restarts and resume will pick it up.`,
  ].join('\n');
}

function formatForegroundAgentSuccess(
  handle: SubagentHandle,
  result: string,
  stopCode: string | undefined,
): string {
  const reason: SubagentStopReason =
    stopCode === REPEAT_BREAKER_STOP_REASON ? 'repeat_breaker' : 'completed';
  const lines = [
    `agent_id: ${handle.agentId}`,
    `actual_subagent_type: ${handle.profileName}`,
    'status: completed',
    `stop_reason: ${reason}`,
  ];
  if (reason === 'repeat_breaker') lines.push(REPEAT_BREAKER_NOTICE);
  lines.push('', '[summary]', result, '', resumeHint(handle.agentId, '...'));
  const next = nextStep(reason);
  if (next !== undefined) lines.push(next);
  return lines.join('\n');
}

function formatForegroundAgentFailure(
  handle: SubagentHandle,
  message: string,
  reason: SubagentStopReason,
  partialOutput: string,
): string {
  const lines = [
    `agent_id: ${handle.agentId}`,
    `actual_subagent_type: ${handle.profileName}`,
    'status: failed',
    `stop_reason: ${reason}`,
    '',
    `subagent error: ${message}`,
    '',
    partialOutput.length > 0 ? partialOutput : NO_PARTIAL_OUTPUT,
    '',
  ];
  if (reason !== 'cancelled') lines.push(resumeHint(handle.agentId, 'continue'));
  const next = nextStep(reason);
  if (next !== undefined) lines.push(next);
  return lines.join('\n');
}

function launchErrorMessage(error: unknown, signal: AbortSignal): string {
  if (isUserCancellation(signal.reason)) return USER_INTERRUPTED_SUBAGENT_MESSAGE;
  if (isAbortError(error)) return formatSubagentStoppedMessage(errorMessage(signal.reason));
  return error instanceof Error ? error.message : String(error);
}

function formatSubagentStoppedMessage(reason: string | undefined): string {
  const normalized = reason?.trim();
  if (normalized === userCancellationReason().message) return USER_INTERRUPTED_SUBAGENT_MESSAGE;
  if (normalized === undefined || normalized.length === 0) return SUBAGENT_STOPPED_MESSAGE;
  return `${SUBAGENT_STOPPED_MESSAGE} Reason: ${truncateReason(normalized)}`;
}

function errorMessage(error: unknown): string | undefined {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return undefined;
}
