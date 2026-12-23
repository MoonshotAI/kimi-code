import { Service } from '#/_base/di/service';
import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import type { AgentContext } from '#/agent/agentContext/agentContext';
import { Error2, ErrorCodes } from '#/errors';
import {
  type IAgentScopeHandle
} from '#/_base/di/scope';
import { Emitter } from '#/_base/event';
import { applyProfilePromptPrefix } from '#/app/agentProfileCatalog/promptPrefix';
import {
  subagentAllowlistFor,
  subagentTypeNotAllowedMessage,
  withoutDelegatingTargets,
} from '#/app/agentProfileCatalog/profile-shared';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import { intersectToolPolicies } from '#/agent/toolPolicy/evaluate';
import { IAgentUserToolService } from '#/agent/userTool/userTool';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentEnvironmentBindingService } from '#/agent/environmentBinding/environmentBinding';
import type { Environment } from '#/environment/environment';
import { IConfigService } from '#/app/config/config';
import { ILogService } from '#/_base/log/log';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { EnvironmentWorkspaceView } from '#/environment/environmentWorkspaceView';
import { IAgentLifecycleService } from '#/session/agentLifecycle/agentLifecycle';

import {
  type AgentRunHandle,
  type AgentRunRequest,
  type AgentTaskStartHookContext,
  type AgentTaskStopHookContext,
  ISessionSubagentService,
  type RunAgentOptions,
} from './subagent';
import { runAgentTurn } from './runAgentTurn';
import { resolveSubagentBinding, wrapSubagentModelError } from './configSection';
import { trackSubagentSpawnFailed } from './secondaryModelTelemetry';
import {
  DEFAULT_PROFILE_NAME,
  type SpawnSubagentOptions,
  type SpawnedSubagent,
  type SubagentSpawnPlan,
  type SubagentSpawnPlanInput,
} from './spawn';
import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';

export class SessionSubagentService extends Service implements ISessionSubagentService {
  declare readonly _serviceBrand: undefined;

  private readonly startTaskListeners = new Set<(context: AgentTaskStartHookContext) => void | Promise<void>>();

  onWillStartAgentTask(listener: (context: AgentTaskStartHookContext) => void | Promise<void>): IDisposable {
    this.startTaskListeners.add(listener);
    return toDisposable(() => {
      this.startTaskListeners.delete(listener);
    });
  }

  async runWillStartAgentTask(context: AgentTaskStartHookContext): Promise<void> {
    await Promise.all([...this.startTaskListeners].map(async (listener) => listener(context)));
  }
  private readonly onDidStopAgentTaskEmitter = this._register(
    new Emitter<AgentTaskStopHookContext>(),
  );

  get onDidStopAgentTask() {
    return this.onDidStopAgentTaskEmitter.event;
  }

  constructor(
    @IAgentLifecycleService private readonly agentLifecycle: IAgentLifecycleService,
    @ISessionAgentProfileCatalog private readonly catalog: ISessionAgentProfileCatalog,
    @IConfigService private readonly configService: IConfigService,
    @IProviderCatalogService private readonly modelCatalog: IProviderCatalogService,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @ILogService private readonly log: ILogService,
  ) {
    super();
  }

  run(agent: AgentContext, request: AgentRunRequest, opts: RunAgentOptions): Promise<AgentRunHandle> {
    const handle = this.agentLifecycle.handleOf(agent.agentId);
    if (handle === undefined) {
      throw new Error2(ErrorCodes.AGENT_NOT_FOUND, `Agent "${agent.agentId}" does not exist`, {
        details: { agentId: agent.agentId },
      });
    }
    return runAgentTurn(handle, request, { signal: opts.signal, onReady: opts.onReady });
  }

  async planSpawn(input: SubagentSpawnPlanInput): Promise<SubagentSpawnPlan> {
    const caller = this.requireCaller(input.callerAgentId);
    await this.catalog.ready;
    const own = caller.accessor.get(IAgentLoopService).data();
    const requestedProfileName =
      input.profileName !== undefined && input.profileName.length > 0
        ? input.profileName
        : DEFAULT_PROFILE_NAME;
    let allowlist = subagentAllowlistFor(this.catalog, own);
    if (allowlist !== undefined && own.subagents === undefined) {
      allowlist = withoutDelegatingTargets(this.catalog, allowlist);
    }
    if (allowlist !== undefined && !allowlist.includes(requestedProfileName)) {
      throw new Error2(
        ErrorCodes.AGENT_TYPE_NOT_ALLOWED,
        subagentTypeNotAllowedMessage(requestedProfileName, allowlist),
        { details: { profileName: requestedProfileName, allowlist } },
      );
    }
    const profile = this.catalog.get(requestedProfileName);
    if (profile === undefined) {
      throw new Error2(ErrorCodes.PROFILE_UNKNOWN, `Unknown agent type: "${requestedProfileName}"`, {
        details: { profileName: requestedProfileName },
      });
    }
    if (own.modelAlias === undefined) {
      throw new Error2(ErrorCodes.MODEL_NOT_CONFIGURED, 'Caller agent has no model bound', {
        details: { agentId: input.callerAgentId },
      });
    }
    let binding: ReturnType<typeof resolveSubagentBinding>;
    try {
      binding = resolveSubagentBinding(
        this.configService,
        this.modelCatalog,
        { modelAlias: own.modelAlias, thinkingLevel: own.thinkingLevel },
        input.model,
      );
    } catch (error) {
      trackSubagentSpawnFailed(
        caller,
        this.configService,
        this.modelCatalog,
        { profileName: requestedProfileName, callerModel: own.modelAlias, requestedModel: input.model },
        error,
      );
      throw error;
    }
    try {
      this.modelCatalog.get(binding.model);
    } catch (error) {
      const wrapped = wrapSubagentModelError(error, binding.model, own.modelAlias);
      trackSubagentSpawnFailed(
        caller,
        this.configService,
        this.modelCatalog,
        { profileName: requestedProfileName, callerModel: own.modelAlias, boundModel: binding.model },
        error,
      );
      throw wrapped;
    }
    return {
      profileName: profile.name,
      model: binding.model,
      modelSource: binding.modelSource,
      thinking: binding.thinking,
    };
  }

  async spawn(opts: SpawnSubagentOptions): Promise<SpawnedSubagent> {
    const caller = this.requireCaller(opts.callerAgentId);
    const { plan } = opts;
    const callerBinding = caller.accessor.get(IAgentEnvironmentBindingService).current;
    const lease = await caller.accessor.get(IAgentEnvironmentService).acquireWhenReady(['process']);
    try {
      let created: IAgentScopeHandle;
      try {
        const createdContext = await this.agentLifecycle.create({
          binding: {
            profile: plan.profileName,
            model: plan.model,
            thinking: plan.thinking,
          },
          labels: opts.labels,
          environmentId: callerBinding.environmentId,
          environmentCwd: callerBinding.cwd,
        });
        created = this.agentLifecycle.handleOf(createdContext.agentId)!;
      } catch (error) {
        const callerModel = caller.accessor.get(IAgentLoopService).data().modelAlias;
        trackSubagentSpawnFailed(
          caller,
          this.configService,
          this.modelCatalog,
          { profileName: plan.profileName, callerModel, boundModel: plan.model },
          error,
        );
        throw wrapSubagentModelError(error, plan.model, callerModel);
      }
      created.accessor
        .get(IAgentPermissionModeService)
        .setMode(caller.accessor.get(IAgentPermissionModeService).mode);
      this.inheritToolBoundary(caller, created);
      created.accessor
        .get(IAgentUserToolService)
        .inheritUserTools(caller.accessor.get(IAgentUserToolService));
      const promptText = await this.applyPromptPrefix(
        plan.profileName,
        opts.prompt,
        lease.environment,
        callerBinding.cwd,
      );
      return {
        agentId: created.id,
        profileName: plan.profileName,
        model: plan.model,
        modelSource: plan.modelSource,
        promptText,
      };
    } finally {
      lease.dispose();
    }
  }

  notifyAgentTaskStopped(context: AgentTaskStopHookContext): void {
    this.onDidStopAgentTaskEmitter.fire(context);
  }

  private async applyPromptPrefix(
    profileName: string,
    prompt: string,
    environment: Environment,
    cwd: string | undefined,
  ): Promise<string> {
    const profile = this.catalog.get(profileName);
    if (profile?.promptPrefix === undefined) return prompt;
    const view = new EnvironmentWorkspaceView(environment, {
      workDir: cwd ?? this.sessionContext.cwd,
    });
    return applyProfilePromptPrefix(profile, prompt, {
      cwd: view.workDir,
      process: environment.process!,
      log: this.log,
    });
  }

  private inheritToolBoundary(caller: IAgentScopeHandle, created: IAgentScopeHandle): void {
    const callerProfile = caller.accessor.get(IAgentLoopService).data();
    const childLoop = created.accessor.get(IAgentLoopService);
    const childProfile = childLoop.data();
    const boundary = intersectToolPolicies(
      { tools: callerProfile.activeToolNames, disallowedTools: callerProfile.disallowedTools },
      { tools: childProfile.activeToolNames, disallowedTools: childProfile.disallowedTools },
    );
    if (
      !sameToolList(boundary.tools, childProfile.activeToolNames) ||
      !sameToolList(boundary.disallowedTools, childProfile.disallowedTools)
    ) {
      childLoop.update({
        ...(boundary.tools === undefined ? {} : { activeToolNames: boundary.tools }),
        ...(boundary.disallowedTools === undefined ? {} : { disallowedTools: boundary.disallowedTools }),
      });
    }
  }

  private requireCaller(agentId: string): IAgentScopeHandle {
    const handle = this.agentLifecycle.handleOf(agentId);
    if (handle === undefined) {
      throw new Error2(ErrorCodes.AGENT_NOT_FOUND, `Caller agent "${agentId}" does not exist`, {
        details: { agentId },
      });
    }
    return handle;
  }
}

function sameToolList(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  return (
    left === right ||
    (left !== undefined &&
      right !== undefined &&
      left.length === right.length &&
      left.every((name, index) => name === right[index]))
  );
}
