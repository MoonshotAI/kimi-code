import { IInstantiationService } from "#/_base/di/instantiation";
import { Disposable } from "#/_base/di/lifecycle";
import { ScopeActivation, registerScopedService } from "#/_base/di/scope";
import { Emitter, type Event } from "#/_base/event";
import { ILogService, type ILogger } from "#/_base/log/log";
import { IAgentAgentsMdReminderService } from "#/agent/agentsMdReminder/agentsMdReminder";
import { IAgentChangeNotifierService } from "#/agent/changeNotifier/changeNotifier";
import type { LoopControl } from "#/agent/loop/configSection";
import type { ResolvedAgentProfile, SystemPromptContext } from "#/agent/profile/profile";
import { IAgentEnvironmentService } from "#/agent/environmentBinding/agentEnvironment";
import { IAgentScopeContext } from "#/agent/scopeContext/scopeContext";
import { IAgentStateService } from "#/agent/state/agentState";
import { TOOLS_SECTION, type ToolsConfig } from "#/agent/toolPolicy/configSection";
import { getAgentToolContributions } from "#/agent/toolRegistry/toolContribution";
import { IAgentToolRegistryService } from "#/agent/toolRegistry/toolRegistry";
import { AgentStatusUpdated } from "#/agent/usage/usageEvents";
import { IAgentIdentity } from "#/app/agentIdentity/agentIdentity";
import { DEFAULT_AGENT_PROFILE_NAME } from "#/app/agentProfileCatalog/agentProfileCatalog";
import type { SystemPromptRenderResult } from "#/app/agentProfileCatalog/agentProfileCatalog";
import { IBuiltinAgentProfileLoader } from "#/app/agentProfileCatalog/builtinAgentProfileLoader";
import { loadCuratedAdaptation } from "#/app/agentProfileCatalog/modelAdaptations";
import { IBootstrapService } from "#/app/bootstrap/bootstrap";
import { IConfigService } from "#/app/config/config";
import { IProviderDiscoveryService } from "#/app/kosongConfig/discovery";
import { IPluginService } from "#/app/plugin/plugin";
import { LifecycleScope } from "#/app/scopes";
import { ITelemetryService } from "#/app/telemetry/telemetry";
import { ErrorCodes, Error2 } from "#/errors";
import { IGitMemoryService } from "#/features/gitMemory/gitMemoryService";
import { IAssociativeMemoryService } from "#/features/associativeMemory/service";
import { ISessionNotify } from "#/features/notify/sessionNotify";
import { NOTIFY_USER_TOOL_NAME } from "#/features/notify/tools/notify-user/notify-user";
import { EXIT_PLAN_MODE_TOOL_NAME } from "#/features/plan/tools/exit-plan-mode/exit-plan-mode";
import { ISessionSkillCatalog } from "#/features/skill/session/skillCatalog";
import { TODO_LIST_TOOL_NAME } from "#/features/todo/todoItem";
import type { LlmModelSpec, LlmSampling } from "@moonshot-ai/core/llm/request";
import { IModelCatalog, type Model } from "#/llm-adapter/model/catalog";
import type { InitializedLlmRequestPart } from "@moonshot-ai/core/llm/requester";
import { type ModelOverrides } from "#/llm-adapter/model/model.types";
import type { ModelsSection } from "#/provider-catalog/model/model";
import { ManagedPolicyErrors } from "#/app/managedPolicy/errors";
import { EnvironmentWorkspaceView } from "#/environment/environmentWorkspaceView";
import { ISessionContext } from "#/session/sessionContext/sessionContext";
import { ISessionInstructionsProvider } from "#/session/sessionInstructions/instructionsProvider";
import { ISessionToolPolicy } from "#/session/sessionToolPolicy/sessionToolPolicy";
import { ISessionToolPolicyGate } from "#/session/sessionToolPolicyGate/sessionToolPolicyGate";
import { ISessionWorkspaceContext } from "#/session/workspaceContext/workspaceContext";
import { IEventDispatcher } from "#/state/eventDispatcher";
import { defineState } from "#/state/state";
import type { ToolSource } from "#/tool/toolContract";
import { type ThinkingEffort } from "#human/llm/thinking";
import { IAgentProfileService, ProfileError, ProfileErrors } from "./profile";
import { isToolActive, isToolActiveComposed, findInactiveToolPatterns, literalToolNames, type InactiveToolPattern } from "#/agent/toolPolicy/evaluate";
import { IEventBus } from "#/app/event/eventBus";
import { CompactionCompleted } from "#/agent/fullCompaction/compactionOps";
import { MAIN_AGENT_ID } from "#/session/agentLifecycle/agentLifecycle";
import { IProtocolAdapterRegistry } from "#/llm-adapter/protocol/protocol";
import { ISessionAgentProfileCatalog } from "#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog";
import { renderAgentProfilePrompt, rootDelegationExtras, subagentAllowlistFor, withoutDelegatingTargets } from "#/app/agentProfileCatalog/profile-shared";
import { DEFAULT_MODEL_SECTION, MODEL_OVERRIDES_SECTION, MODELS_SECTION, THINKING_SECTION } from "#/app/kosongConfig/configSection";
import { fromLlmModelSpec, toLlmCapability, UNKNOWN_CAPABILITY, type ModelCapability } from "#/provider-catalog/capability";
import { drivesThinkingThroughTraits, modelSupportsThinkingEffort, normalizeRequestedThinkingEffort, resolveForcedThinkingEffort, resolveThinkingEffortForModel, resolveThinkingKeep, requiresStrictThinkingValidation, type ThinkingConfig } from "#/llm-adapter/model/thinking";
import { blockedErrorMessage, IManagedPolicyService, modelPolicyViolation, type ManagedModelsPolicy } from "#/app/managedPolicy/managedPolicy";
import { extractAgentsMdPathsFromSystemPrompt, prepareSystemPromptContext, splitAgentsMdFiles, type LoadedAgentsMd } from "./context";
import type { ApplyProfileOptions, BindAgentInput, ProfileBindingSnapshot, ProfileData, ProfileModelContext, ProfileServiceOptions, ProfileSetModelResult, ProfileUpdateData } from "./profile";
import { profileActiveToolsKey, ConfigUpdate, ProfileBind, profileKey, ToolsResetActiveTools, ToolsSetActiveTools, WarningIssued, profileManagedFallbackWarningsKey, type ActiveToolsState, type ConfigUpdatePayload, type ProfileModelState } from "./profileOps";

export type { WarningEvent } from '#/errors';

function describeInactiveToolPattern(
  context: string,
  field: string,
  issue: InactiveToolPattern,
): string {
  switch (issue.kind) {
    case 'unknown-tool':
      return `Tool pattern "${issue.pattern}" in ${context} ${field} does not match any registered or built-in tool; it will never activate anything.`;
    case 'wildcard-not-mcp':
      return `Tool pattern "${issue.pattern}" in ${context} ${field} uses wildcards, which only match MCP tools (names starting with "mcp__"); it will never activate anything.`;
    case 'incomplete-mcp-name':
      return `Tool pattern "${issue.pattern}" in ${context} ${field} matches no tool; use "${issue.pattern}__*" to match the whole MCP server.`;
  }
}

export const PLUGIN_SECTIONS_MAX_BYTES = 64 * 1024;

export const profileActiveToolNamesOverlayKey = defineState<readonly string[] | undefined>(
  'profile.activeToolNamesOverlay',
  () => undefined as readonly string[] | undefined,
);
export const profileAgentsMdWarningKey = defineState<string | undefined>(
  'profile.agentsMdWarning',
  () => undefined as string | undefined,
);
export const profileEmittedThinkingEffortWarningsKey = defineState<Set<string>>(
  'profile.emittedThinkingEffortWarnings',
  () => new Set(),
);
export const profileEmittedToolPatternWarningsKey = defineState<Set<string>>(
  'profile.emittedToolPatternWarnings',
  () => new Set(),
);
export const profileEmittedPluginBudgetWarningsKey = defineState<Set<string>>(
  'profile.emittedPluginBudgetWarnings',
  () => new Set(),
);

export class AgentProfileService extends Disposable implements IAgentProfileService {
  declare readonly _serviceBrand: undefined;

  private optionsValue: ProfileServiceOptions = {};
  private readonly _onDidDispatchChange = this._register(
    new Emitter<ProfileBind | ConfigUpdate | ToolsSetActiveTools>('profileDispatchChange'),
  );
  readonly onDidDispatchChange: Event<ProfileBind | ConfigUpdate | ToolsSetActiveTools> =
    this._onDidDispatchChange.event;

  private get activeToolNames(): ActiveToolsState {
    return (
      this.activeToolNamesOverlay ?? (this.states.get(profileActiveToolsKey) as ActiveToolsState)
    );
  }

  private activeProfile: ResolvedAgentProfile | undefined;
  private registered = false;

  private frozenSkillListing: string | undefined;
  private frozenPluginSections: string | undefined;
  private readonly modelAdaptationCache = new Map<string, string | undefined>();

  constructor(
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IConfigService private readonly config: IConfigService,
    @IModelCatalog private readonly modelCatalog: IModelCatalog,
    @IProtocolAdapterRegistry private readonly protocolAdapters: IProtocolAdapterRegistry,
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @ISessionContext private readonly sessionContext: ISessionContext,
    @IBootstrapService private readonly bootstrap: IBootstrapService,
    @ISessionNotify private readonly notify: ISessionNotify,
    @ISessionWorkspaceContext private readonly workspace: ISessionWorkspaceContext,
    @ISessionAgentProfileCatalog private readonly catalog: ISessionAgentProfileCatalog,
    @ISessionSkillCatalog private readonly skillCatalog: ISessionSkillCatalog,
    @ISessionInstructionsProvider private readonly instructions: ISessionInstructionsProvider,
    @ISessionToolPolicy private readonly sessionToolPolicy: ISessionToolPolicy,
    @ISessionToolPolicyGate private readonly toolPolicyGate: ISessionToolPolicyGate,
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @IBuiltinAgentProfileLoader private readonly builtinProfiles: IBuiltinAgentProfileLoader,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentStateService private readonly states: IAgentStateService,
    @IPluginService private readonly plugins: IPluginService,
    @IAgentIdentity private readonly identity: IAgentIdentity,
    @IAgentAgentsMdReminderService private readonly agentsMdReminder: IAgentAgentsMdReminderService,
    @IProviderDiscoveryService private readonly discovery: IProviderDiscoveryService,
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @ILogService private readonly log: ILogger,
    @IGitMemoryService private readonly gitMemory: IGitMemoryService,
    @IAssociativeMemoryService private readonly associativeMemory: IAssociativeMemoryService,
    @IManagedPolicyService private readonly managedPolicy: IManagedPolicyService,
  ) {
    super();
    this.register();
    this.configure({});
    this._register(
      this.dispatcher.hooks.onDidRestore.register('profile', async (_ctx, next) => {
        const replacement =
          this.modelAlias === undefined
            ? undefined
            : this.discovery.retiredModelReplacement(this.modelAlias);
        if (replacement !== undefined) await this.setModel(replacement).catch(() => {});
        this.syncTelemetryModelContext(this.modelAlias);
        await this.refreshBoundSubagentAllowlistInternal();
        await next();
      }),
    );
    this._register(
      this.catalog.onDidChange(() => {
        void this.refreshBoundSubagentAllowlistInternal().catch(() => {});
      }),
    );
    this._register(
      this.config.onDidSectionChange(({ domain }) => {
        if (domain === TOOLS_SECTION) {
          this.publishToolPatternWarnings();
        }
      }),
    );
    this._register(
      this.discovery.onDidRetireModel(({ from, to }) => {
        if (this.modelAlias === from) void this.setModel(to).catch(() => {});
      }),
    );
    const eventBus = this.instantiation.invokeFunction((accessor) => accessor.get(IEventBus));
    this._register(
      eventBus.subscribe(CompactionCompleted, (event) => {
        if (event.agentId === this.scopeContext.agentId) {
          this.frozenSkillListing = undefined;
          this.skillCatalog.resetCatalogWindow?.();
        }
      }),
    );
  }

  register(): void {
    if (this.registered) return;
    this.registered = true;
    this.states.contributeState(profileKey);
    this.states.contributeState(profileActiveToolsKey);
    this.states.contributeState(profileActiveToolNamesOverlayKey);
    this.states.contributeState(profileAgentsMdWarningKey);
    this.states.contributeState(profileEmittedThinkingEffortWarningsKey);
    this.states.contributeState(profileEmittedToolPatternWarningsKey);
    this.states.contributeState(profileEmittedPluginBudgetWarningsKey);
  }

  private get activeToolNamesOverlay(): readonly string[] | undefined {
    return this.states.get(profileActiveToolNamesOverlayKey);
  }

  private set activeToolNamesOverlay(value: readonly string[] | undefined) {
    this.states.set(profileActiveToolNamesOverlayKey, value);
  }

  private get agentsMdWarning(): string | undefined {
    return this.states.get(profileAgentsMdWarningKey);
  }

  private set agentsMdWarning(value: string | undefined) {
    this.states.set(profileAgentsMdWarningKey, value);
  }

  private get emittedThinkingEffortWarnings(): Set<string> {
    return this.states.get(profileEmittedThinkingEffortWarningsKey);
  }

  private get emittedToolPatternWarnings(): Set<string> {
    return this.states.get(profileEmittedToolPatternWarningsKey);
  }

  private get emittedPluginBudgetWarnings(): Set<string> {
    return this.states.get(profileEmittedPluginBudgetWarningsKey);
  }

  configure(options: ProfileServiceOptions): void {
    this.optionsValue = {
      emitStatusUpdated: options.emitStatusUpdated ?? this.optionsValue.emitStatusUpdated,
    };
  }

  update(changed: ProfileUpdateData): void {
    const { activeToolNames, ...configChanged } = changed;
    if (changed.profileName !== undefined && this.activeProfile?.name !== changed.profileName) {
      this.activeProfile = undefined;
    }
    if (Object.keys(configChanged).length > 0) {
      const event = new ConfigUpdate(this.resolveConfigPayload(configChanged));
      void this.dispatcher.dispatch(event);
      this._onDidDispatchChange.fire(event);
      this.afterConfigDispatchInternal(configChanged);
    }
    if (activeToolNames !== undefined) {
      this.setActiveTools(activeToolNames);
    }
  }

  applyBindingSnapshot(snapshot: ProfileBindingSnapshot): ProfileBindingSnapshot {
    this.activeProfile = undefined;
    this.activeToolNamesOverlay = undefined;
    const agentsMdPaths =
      snapshot.agentsMdPaths ?? extractAgentsMdPathsFromSystemPrompt(snapshot.systemPrompt);
    const event = new ProfileBind({
      agentId: this.scopeContext.agentId,
      modelAlias: snapshot.modelAlias,
      profileName: snapshot.profileName,
      thinkingEffort: snapshot.thinkingLevel,
      systemPrompt: snapshot.systemPrompt,
      environmentDisclosure: snapshot.environmentDisclosure,
      renderGeneration: snapshot.renderGeneration,
      agentsMdPaths,
      activeToolNames: snapshot.activeToolNames,
      disallowedTools: snapshot.disallowedTools ?? [],
      subagents: snapshot.subagents,
    });
    void this.dispatcher.dispatch(event);
    this._onDidDispatchChange.fire(event);
    this.afterConfigDispatchInternal({
      modelAlias: snapshot.modelAlias,
      profileName: snapshot.profileName,
      thinkingLevel: snapshot.thinkingLevel,
      systemPrompt: snapshot.systemPrompt,
      environmentDisclosure: snapshot.environmentDisclosure,
      agentsMdPaths,
      disallowedTools: snapshot.disallowedTools ?? [],
    });
    this.agentsMdReminder.seedInjected(agentsMdPaths, this.workspace.workDir);
    if (snapshot.modelAlias === undefined) return { ...snapshot, agentsMdPaths };
    const aligned = this.alignRestoredModel(snapshot.modelAlias);
    if (aligned.violation === undefined || aligned.modelAlias === snapshot.modelAlias) {
      return { ...snapshot, agentsMdPaths };
    }
    this.warnManagedFallback(
      `Restored model "${snapshot.modelAlias}" is blocked by managed policy (${aligned.violation}); using "${aligned.modelAlias}".`,
    );
    return { ...snapshot, modelAlias: aligned.modelAlias, agentsMdPaths };
  }

  warnManagedFallback(message: string): void {
    this.states.get(profileManagedFallbackWarningsKey).add(message);
    void this.dispatcher.dispatch(
      new WarningIssued({
        agentId: this.scopeContext.agentId,
        code: 'managed-policy-fallback',
        message,
      }),
    );
  }

  getManagedFallbackWarnings(): readonly string[] {
    return [...this.states.get(profileManagedFallbackWarningsKey)];
  }

  private get managedModelsPolicy(): ManagedModelsPolicy {
    return this.managedPolicy?.policy?.models ?? {};
  }

  private get pinnedModelAlias(): string | undefined {
    const pinned = this.managedPolicy?.managedConfig?.[DEFAULT_MODEL_SECTION];
    return typeof pinned === 'string' && pinned.length > 0 ? pinned : undefined;
  }

  private modelViolation(alias: string, model: Model): string | undefined {
    const pinned = this.pinnedModelAlias;
    if (pinned !== undefined && alias !== pinned) {
      const displayName = this.resolveModelForThinking(pinned)?.displayName;
      const target =
        displayName !== undefined && displayName.length > 0 && displayName !== pinned
          ? `"${displayName}" (${pinned})`
          : `"${pinned}"`;
      return `model is pinned to ${target}`;
    }
    return modelPolicyViolation(this.managedModelsPolicy, {
      alias,
      id: model.id,
      providerName: model.providerName,
      providerType: model.providerType,
    });
  }

  private assertModelAllowed(alias: string): Model {
    const model = this.modelCatalog.get(alias);
    const violation = this.modelViolation(alias, model);
    if (violation !== undefined) {
      throw new Error2(
        ManagedPolicyErrors.codes.MANAGED_POLICY_BLOCKED,
        blockedErrorMessage(violation),
      );
    }
    return model;
  }

  alignRestoredModel(alias: string): { readonly modelAlias: string; readonly violation?: string } {
    const existing = this.resolveModelForThinking(alias);
    if (existing === undefined) return { modelAlias: alias };
    const violation = this.modelViolation(alias, existing);
    if (violation === undefined) return { modelAlias: alias };
    return { modelAlias: this.findManagedFallbackModel(), violation };
  }

  private findManagedFallbackModel(): string {
    const pinned = this.pinnedModelAlias;
    const candidates =
      pinned !== undefined
        ? [pinned]
        : Object.keys(this.config.get<ModelsSection>(MODELS_SECTION) ?? {});
    for (const candidate of candidates) {
      const model = this.resolveModelForThinking(candidate);
      if (model !== undefined && this.modelViolation(candidate, model) === undefined) {
        return candidate;
      }
    }
    throw new Error2(
      ManagedPolicyErrors.codes.MANAGED_POLICY_BLOCKED,
      blockedErrorMessage('no configured model satisfies the managed model policy'),
    );
  }

  private bindSubagents(
    profileName: string | undefined,
    subagents: readonly string[] | undefined,
  ): readonly string[] | undefined {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID) return subagents;
    const caller = { profileName, subagents };
    const extras = rootDelegationExtras(this.catalog, caller, this.catalog.list());
    const allowlist = subagentAllowlistFor(this.catalog, caller, extras);
    if (allowlist === undefined) return subagents;
    if (subagents !== undefined) return allowlist;
    return withoutDelegatingTargets(this.catalog, allowlist);
  }

  private async refreshBoundSubagentAllowlistInternal(): Promise<void> {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID || this.profileName === undefined) return;
    await this.catalog.ready;
    const snapshot = this.data();
    const subagents = this.bindSubagents(snapshot.profileName, snapshot.subagents);
    if (
      subagents?.length !== snapshot.subagents?.length ||
      subagents?.some((name, index) => name !== snapshot.subagents?.[index])
    ) {
      this.applyBindingSnapshot({ ...snapshot, subagents });
    }
  }

  async bind(input: BindAgentInput): Promise<ProfileBindingSnapshot> {
    await this.catalog.ready;
    await this.identity.resolved();
    this.assertBindable(input.profile);
    const profile = this.catalog.get(input.profile);
    if (profile === undefined) {
      const available = this.catalog
        .list()
        .map((p) => p.name)
        .join(', ');
      throw new ProfileError(
        ProfileErrors.codes.PROFILE_UNKNOWN,
        `Unknown agent profile: "${input.profile}". Available profiles: ${available}`,
        { profile: input.profile, available },
      );
    }
    let alias = input.model ?? this.config.get<string>('defaultModel');
    if (alias === undefined || alias === '') {
      throw new ProfileError(
        ProfileErrors.codes.MODEL_NOT_CONFIGURED,
        `model is required to bind profile "${input.profile}" (no default model configured)`,
      );
    }
    if (input.model === undefined) {
      const aligned = this.alignRestoredModel(alias);
      if (aligned.violation !== undefined && aligned.modelAlias !== alias) {
        this.warnManagedFallback(
          `Default model "${alias}" is blocked by managed policy (${aligned.violation}); using "${aligned.modelAlias}".`,
        );
        alias = aligned.modelAlias;
      }
    }
    const model = this.assertModelAllowed(alias);
    if (input.strictThinking === true && input.thinking !== undefined) {
      this.assertThinkingEffortSupported(input.thinking, model, alias);
    }

    await this.sessionToolPolicy.ready;
    const context = await this.buildSystemPromptContext(profile, { pendingModelAlias: alias });
    this.assertBindable(profile.name);
    const currentProfileName = this.profileName;
    const rendered = renderAgentProfilePrompt(profile, context);
    this.activeProfile = profile;
    this.cacheAgentsMdWarning(context);

    const thinkingLevel = this.resolveThinkingEffort(
      input.thinking ?? (currentProfileName !== undefined ? this.thinkingLevel : undefined),
      model,
    );

    this.activeToolNamesOverlay = undefined;
    const event = new ProfileBind({
      agentId: this.scopeContext.agentId,
      modelAlias: alias,
      profileName: profile.name,
      thinkingEffort: thinkingLevel,
      systemPrompt: rendered.text,
      environmentDisclosure: rendered.environment,
      agentsMdPaths: context.agentsMdPaths ?? [],
      activeToolNames: profile.tools,
      disallowedTools: profile.disallowedTools ?? [],
      subagents: this.bindSubagents(profile.name, profile.subagents),
    });
    await this.dispatcher.dispatch(event);
    this._onDidDispatchChange.fire(event);
    this.afterConfigDispatchInternal({
      modelAlias: alias,
      profileName: profile.name,
      thinkingLevel,
      systemPrompt: rendered.text,
      disallowedTools: profile.disallowedTools ?? [],
    });
    this.seedAgentsMdReminder(context, rendered);
    await this.seedChangeNotifierBeliefs(context);

    this.publishAgentsMdWarning();
    this.publishToolPatternWarnings(profile);
    return {
      modelAlias: alias,
      profileName: profile.name,
      thinkingLevel,
      systemPrompt: rendered.text,
      environmentDisclosure: rendered.environment,
      agentsMdPaths: context.agentsMdPaths ?? [],
      activeToolNames: profile.tools,
      disallowedTools: profile.disallowedTools ?? [],
      subagents: this.bindSubagents(profile.name, profile.subagents),
    };
  }

  async setModel(alias: string): Promise<ProfileSetModelResult> {
    const model = this.modelCatalog.get(alias);
    if (this.profileName === undefined) {
      await this.bind({ profile: DEFAULT_AGENT_PROFILE_NAME, model: alias });
      this.telemetry.track2('model_switch', { model: alias });
    } else if (this.modelAlias !== alias) {
      this.update({ modelAlias: alias });
      this.telemetry.track2('model_switch', { model: alias });
    }
    return {
      model: alias,
      providerName: model.providerName,
    };
  }

  setThinking(level: string): void {
    const previousEffort = this.thinkingLevel;
    this.assertThinkingEffortSupported(level, this.tryResolveRawModel(), this.modelAlias ?? '');
    const normalized = normalizeRequestedThinkingEffort(level);
    this.update({ thinkingLevel: normalized ?? level });
    const effort = this.thinkingLevel;
    if (effort !== previousEffort) {
      this.telemetry.track2('thinking_toggle', {
        enabled: effort !== 'off',
        effort,
        from: previousEffort,
      });
    }
  }

  private assertThinkingEffortSupported(
    requested: string,
    model: Model | undefined,
    modelAlias: string,
  ): void {
    const normalized = normalizeRequestedThinkingEffort(requested);
    if (normalized === undefined || this.supportsThinkingEffort(normalized, model)) return;
    const efforts = model?.supportEfforts ?? [];
    const supported = efforts.length === 0 ? 'off' : ['off', ...efforts].join(', ');
    throw new ProfileError(
      ProfileErrors.codes.MODEL_CONFIG_INVALID,
      `Thinking effort "${requested}" is not supported by model "${modelAlias}". Supported efforts: ${supported}.`,
    );
  }

  getModel(): string {
    return this.modelAlias ?? '';
  }

  useProfile(
    profile: ResolvedAgentProfile,
    context: SystemPromptContext,
  ): ProfileUpdateData & SystemPromptRenderResult {
    this.activeProfile = profile;
    const rendered = renderAgentProfilePrompt(profile, context);
    const changed: ProfileUpdateData = {
      profileName: profile.name,
      systemPrompt: rendered.text,
      environmentDisclosure: rendered.environment,
      agentsMdPaths: context.agentsMdPaths ?? [],
      disallowedTools: profile.disallowedTools ?? [],
    };
    this.update(changed);
    this.setActiveTools(profile.tools);
    return { ...changed, ...rendered };
  }

  async applyProfile(profile: ResolvedAgentProfile, options?: ApplyProfileOptions): Promise<ProfileUpdateData> {
    const context = await this.buildSystemPromptContext(profile, options);
    const applied = this.useProfile(profile, context);
    this.warnAboutDroppedVars(applied, profile.name);
    this.seedAgentsMdReminder(context, applied);
    await this.seedChangeNotifierBeliefs(context);
    this.cacheAgentsMdWarning(context);
    this.publishAgentsMdWarning();
    this.publishToolPatternWarnings(profile);
    return applied;
  }

  private warnAboutDroppedVars(rendered: SystemPromptRenderResult, profileName: string): void {
    const dropped = rendered.droppedVars;
    if (dropped === undefined || dropped.length === 0) return;
    this.log.warn(
      `system prompt template for profile "${profileName}" ignored supplied variables: ${dropped.join(', ')}`,
    );
  }

  private seedAgentsMdReminder(
    context: SystemPromptContext,
    rendered: SystemPromptRenderResult,
  ): void {
    if (this.promptDroppedAgentsMd(rendered)) return;
    this.agentsMdReminder.seedInjected(
      context.agentsMdPaths ?? [],
      context.cwd ?? this.sessionContext.cwd,
    );
  }

  private promptDroppedAgentsMd(rendered: SystemPromptRenderResult): boolean {
    return rendered.droppedVars?.includes('agents_md') === true;
  }

  private async seedChangeNotifierBeliefs(context: SystemPromptContext): Promise<void> {
    await this.instantiation.invokeFunction((accessor) =>
      accessor.get(IAgentChangeNotifierService).seedBeliefs({
        agentsMd: context.agentsMd ?? '',
        agentsMdPaths: context.agentsMdPaths ?? [],
        skillsListing: context.skills ?? '',
      }),
    );
  }

  getAgentsMdWarning(): string | undefined {
    return this.agentsMdWarning;
  }

  data(): ProfileData {
    const model = this.tryResolveRawModel();
    return {
      modelAlias: this.modelAlias,
      modelCapabilities: capabilityOf(model),
      profileName: this.profileName,
      thinkingLevel: this.thinkingLevel,
      systemPrompt: this.systemPrompt,
      agentsMdPaths: this.profileState.agentsMdPaths,
      activeToolNames: this.activeToolNames === undefined ? undefined : [...this.activeToolNames],
      disallowedTools: [...(this.profileState.disallowedTools ?? [])],
      subagents:
        this.profileState.subagents === undefined ? undefined : [...this.profileState.subagents],
      environmentDisclosure: this.profileState.environmentDisclosure,
      renderGeneration: this.profileState.renderGeneration,
    };
  }

  getEffectiveThinkingLevel(): ThinkingEffort {
    return this.resolveThinkingState(this.tryResolveRawModel()).effective;
  }

  resolveModelContext(snapshot: ProfileBindingSnapshot = this.profileState): ProfileModelContext {
    const modelAlias = snapshot.modelAlias;
    if (modelAlias === undefined) throw new Error2(ErrorCodes.MODEL_NOT_CONFIGURED, 'Model not set');
    const model = this.assertModelAllowed(modelAlias);
    const loopControl = this.config.get<LoopControl>('loopControl');
    return {
      modelAlias,
      model: toLlmModelSpec(model),
      maxOutputSize: model.maxOutputSize,
      alwaysThinking: model.alwaysThinking || undefined,
      thinkingLevel: this.resolveThinkingState(model).effective,
      reservedContextSize: loopControl?.reservedContextSize,
      compactionTriggerRatio: loopControl?.compactionTriggerRatio,
      compactionMaxAttempts: loopControl?.compactionMaxAttempts,
    };
  }

  resolveRequestParams(): InitializedLlmRequestPart {
    const model = this.tryResolveRawModel();
    const thinking = this.resolveThinkingState(model);
    const thinkingConfig = this.config.get<ThinkingConfig>(THINKING_SECTION);
    const overrides = this.config.get<ModelOverrides>(MODEL_OVERRIDES_SECTION);
    const sampling: LlmSampling = {
      temperature: overrides?.temperature,
      topP: overrides?.topP,
    };
    return {
      model: {
        cacheKey: this.sessionContext.sessionId,
        sampling:
          sampling.temperature === undefined && sampling.topP === undefined ? undefined : sampling,
        thinking: {
          effort: thinking.effective,
          keep: resolveThinkingKeep(
            overrides?.thinkingKeep,
            thinkingConfig?.keep,
            thinking.effective,
          ),
        },
      },
    };
  }

  getModelCapabilities(): ModelCapability {
    return capabilityOf(this.tryResolveRawModel());
  }

  getModelProviderType(alias?: string): string | undefined {
    const effective = alias ?? this.modelAlias ?? this.config.get<string>('defaultModel');
    return this.resolveModelForThinking(effective)?.providerType;
  }

  getMaxOutputSize(): number | undefined {
    return this.tryResolveRawModel()?.maxOutputSize;
  }

  hasModel(): boolean {
    return this.modelAlias !== undefined;
  }

  isRunnable(): boolean {
    return this.profileName !== undefined && this.hasModel();
  }

  hasProvider(): boolean {
    return this.tryResolveRawModel() !== undefined;
  }

  getSystemPrompt(): string {
    return this.systemPrompt;
  }

  getActiveToolNames(): readonly string[] | undefined {
    return this.activeToolNames;
  }

  addActiveTool(name: string): void {
    const activeToolNames = this.activeToolNames;
    if (activeToolNames === undefined || activeToolNames.includes(name)) return;
    this.activeToolNamesOverlay = [...activeToolNames, name];
  }

  getModelWireName(): string | undefined {
    const model = this.tryResolveRawModel();
    return model === undefined
      ? undefined
      : (model.name ?? (model as { readonly spec?: { readonly name?: string } }).spec?.name);
  }

  async refreshActiveTools(): Promise<void> {
    if (this.activeToolNamesOverlay !== undefined) return;
    const name = this.profileName;
    if (name === undefined) return;
    await this.catalog.ready;
    const profile = this.catalog.get(name);
    if (profile === undefined) return;
    const tools = profile.tools;
    if (tools === undefined) return;
    const current = this.states.get(profileActiveToolsKey) as ActiveToolsState;
    if (
      current !== undefined &&
      current.length === tools.length &&
      current.every((toolName, index) => toolName === tools[index])
    ) {
      return;
    }
    this.setActiveTools(tools);
  }

  removeActiveTool(name: string): void {
    const activeToolNames = this.activeToolNames;
    if (activeToolNames === undefined || !activeToolNames.includes(name)) return;
    this.activeToolNamesOverlay = activeToolNames.filter((candidate) => candidate !== name);
  }

  private resolveConfigPayload(
    changed: Omit<ProfileUpdateData, 'activeToolNames'>,
  ): ConfigUpdatePayload {
    const payload: ConfigUpdatePayload = { agentId: this.scopeContext.agentId };
    if (changed.modelAlias !== undefined) payload.modelAlias = changed.modelAlias;
    if (changed.profileName !== undefined) payload.profileName = changed.profileName;
    if (changed.thinkingLevel !== undefined || changed.modelAlias !== undefined) {
      const model = this.resolveModelForThinking(changed.modelAlias ?? this.modelAlias);
      const requested =
        changed.thinkingLevel ?? (this.modelAlias === undefined ? undefined : this.thinkingLevel);
      payload.thinkingEffort = this.resolveThinkingEffort(requested, model);
    }
    if (changed.systemPrompt !== undefined) {
      payload.systemPrompt = changed.systemPrompt;
      if (changed.environmentDisclosure !== undefined) {
        payload.environmentDisclosure = changed.environmentDisclosure;
      }
    }
    if (changed.agentsMdPaths !== undefined) {
      payload.agentsMdPaths = [...changed.agentsMdPaths];
    }
    if (changed.disallowedTools !== undefined) {
      payload.disallowedTools = [...changed.disallowedTools];
    }
    return payload;
  }

  private afterConfigDispatchInternal(changed: Omit<ProfileUpdateData, 'activeToolNames'>): void {
    if (changed.modelAlias !== undefined) {
      this.syncTelemetryModelContext(changed.modelAlias);
    }
    if (changed.modelAlias !== undefined || changed.thinkingLevel !== undefined) {
      this.warnAboutAnthropicThinkingEffort();
    }
    this.emitStatusUpdated(changed.modelAlias !== undefined || changed.thinkingLevel !== undefined);
  }

  private syncTelemetryModelContext(modelAlias: string | undefined): void {
    if (modelAlias === undefined) {
      return;
    }
    const model = this.tryResolveRawModel();
    this.telemetry.setContext({
      model: modelAlias,
      provider_type: model?.providerType ?? model?.protocol,
      protocol: model?.protocol,
    });
  }

  private warnAboutAnthropicThinkingEffort(): void {
    try {
      const model = this.tryResolveRawModel();
      if (model?.protocol !== 'anthropic') return;
      const effort = this.getEffectiveThinkingLevel();
      if (effort === 'on' || effort === 'off') return;

      let code: string;
      let message: string;
      let knownEfforts = '';
      const efforts = model.supportEfforts?.filter((value) => value.length > 0);
      if (efforts === undefined || efforts.length === 0 || efforts.includes(effort)) return;
      knownEfforts = efforts.join(',');
      code = 'anthropic-thinking-effort-not-listed';
      message = `Thinking effort "${effort}" is not listed for model "${model.name}" (known: ${efforts.join(', ')}). The configured value will be sent unchanged to the Anthropic-compatible backend.`;

      const key = [code, model.id, model.name, effort, knownEfforts].join('\u0000');
      if (this.emittedThinkingEffortWarnings.has(key)) return;
      this.emittedThinkingEffortWarnings.add(key);
      void this.dispatcher.dispatch(
        new WarningIssued({ agentId: this.scopeContext.agentId, code, message }),
      );
    } catch {}
  }

  private setActiveTools(names: readonly string[] | undefined): void {
    this.activeToolNamesOverlay = undefined;
    if (names === undefined) {
      void this.dispatcher.dispatch(
        new ToolsResetActiveTools({ agentId: this.scopeContext.agentId }),
      );
      return;
    }
    const event = new ToolsSetActiveTools({ agentId: this.scopeContext.agentId, names: [...names] });
    void this.dispatcher.dispatch(event);
    this._onDidDispatchChange.fire(event);
  }

  private emitStatusUpdated(includeThinkingEffort = false): void {
    const custom = this.optionsValue.emitStatusUpdated;
    if (custom !== undefined) {
      custom();
      return;
    }
    const modelAlias = this.modelAlias;
    if (modelAlias === undefined) return;
    const model = this.tryResolveRawModel();
    const spec = model === undefined ? undefined : toLlmModelSpec(model);
    const maxContextTokens = spec?.maxInputSize ?? spec?.maxContextSize;
    void this.dispatcher.dispatch(
      new AgentStatusUpdated({
        agentId: this.scopeContext.agentId,
        model: modelAlias,
        thinkingEffort: includeThinkingEffort ? this.getEffectiveThinkingLevel() : undefined,
        maxContextTokens:
          maxContextTokens !== undefined && maxContextTokens > 0 ? maxContextTokens : undefined,
      }),
    );
  }

  republishStatus(): void {
    this.emitStatusUpdated(true);
  }

  private get profileState(): ProfileModelState {
    return this.states.get(profileKey);
  }

  private get model(): string {
    const modelAlias = this.modelAlias;
    if (modelAlias === undefined) {
      throw new Error2(ErrorCodes.MODEL_NOT_CONFIGURED, 'Model not set');
    }
    return modelAlias;
  }

  private get modelAlias(): string | undefined {
    return this.profileState.modelAlias;
  }

  private get profileName(): string | undefined {
    return this.profileState.profileName;
  }

  private get systemPrompt(): string {
    return this.profileState.systemPrompt;
  }

  private get thinkingLevel(): ThinkingEffort {
    const stored = this.profileState.thinkingLevel;
    if (stored === 'off' && this.alwaysThinkingModel) {
      return this.resolveThinkingEffort(stored, this.tryResolveRawModel());
    }
    return stored;
  }

  private resolveThinkingState(model: Model | undefined): {
    readonly effective: ThinkingEffort;
    readonly forced: ThinkingEffort | undefined;
  } {
    const base = this.thinkingLevel;
    const forced = resolveForcedThinkingEffort(
      this.config.get<ThinkingConfig>(THINKING_SECTION)?.forcedEffort,
      base,
      drivesThinkingThroughTraits(model?.providerType),
    );
    return { effective: forced ?? base, forced };
  }

  private strictThinkingValidation(model: Model | undefined): boolean {
    if (model === undefined) return false;
    return requiresStrictThinkingValidation(
      this.protocolAdapters,
      model.protocol,
      model.providerType,
    );
  }

  private resolveThinkingEffort(
    requested: string | undefined,
    model: Model | undefined,
  ): ThinkingEffort {
    return resolveThinkingEffortForModel(
      requested,
      this.config.get<ThinkingConfig>(THINKING_SECTION),
      model,
      this.strictThinkingValidation(model),
    );
  }

  private supportsThinkingEffort(effort: ThinkingEffort, model: Model | undefined): boolean {
    return modelSupportsThinkingEffort(effort, model, this.strictThinkingValidation(model));
  }

  private get alwaysThinkingModel(): boolean {
    return this.tryResolveRawModel()?.alwaysThinking === true;
  }

  private tryResolveRawModel(): Model | undefined {
    const alias = this.modelAlias;
    return this.resolveModelForThinking(alias);
  }

  private resolveModelForThinking(alias: string | undefined): Model | undefined {
    if (alias === undefined) return undefined;
    try {
      return this.modelCatalog.get(alias);
    } catch {
      return undefined;
    }
  }

  private assertBindable(requested: string): void {
    const current = this.profileName;
    if (current !== undefined && current !== requested) {
      throw new ProfileError(
        ProfileErrors.codes.PROFILE_ALREADY_BOUND,
        `agent is already bound to profile "${current}"; cannot switch to "${requested}" in this session`,
        { current, requested },
      );
    }
  }

  private cacheAgentsMdWarning(context: Pick<SystemPromptContext, 'agentsMdWarning'>): void {
    this.agentsMdWarning = context.agentsMdWarning;
  }

  private publishAgentsMdWarning(): void {
    const warning = this.agentsMdWarning;
    if (warning === undefined) return;
    void this.dispatcher.dispatch(
      new WarningIssued({
        agentId: this.scopeContext.agentId,
        message: warning,
        code: 'agents-md-oversized',
      }),
    );
  }

  private publishToolPatternWarnings(profile?: ResolvedAgentProfile): void {
    const known = new Set<string>();
    for (const contribution of getAgentToolContributions()) known.add(contribution.options.name);
    for (const ref of this.toolRegistry.listReferences()) known.add(ref.name);
    for (const builtin of this.builtinProfiles.list()) {
      for (const name of literalToolNames([
        ...(builtin.tools ?? []),
        ...(builtin.disallowedTools ?? []),
      ])) {
        known.add(name);
      }
    }
    const checks: {
      context: string;
      field: string;
      patterns: readonly string[] | undefined;
    }[] = [];
    if (profile !== undefined) {
      checks.push(
        { context: `profile "${profile.name}"`, field: 'tools', patterns: profile.tools },
        {
          context: `profile "${profile.name}"`,
          field: 'disallowedTools',
          patterns: profile.disallowedTools,
        },
      );
    }
    const global = this.config.get<ToolsConfig>(TOOLS_SECTION);
    checks.push(
      { context: 'the global [tools] config', field: 'enabled', patterns: global?.enabled },
      { context: 'the global [tools] config', field: 'disabled', patterns: global?.disabled },
    );
    for (const { context, field, patterns } of checks) {
      if (patterns === undefined) continue;
      for (const issue of findInactiveToolPatterns(patterns, (name) => known.has(name))) {
        const key = `${context}|${field}|${issue.pattern}`;
        if (this.emittedToolPatternWarnings.has(key)) continue;
        this.emittedToolPatternWarnings.add(key);
        void this.dispatcher.dispatch(
          new WarningIssued({
            agentId: this.scopeContext.agentId,
            code: 'tool-pattern-no-match',
            message: describeInactiveToolPattern(context, field, issue),
          }),
        );
      }
    }
  }

  private async buildSystemPromptContext(
    profile: ResolvedAgentProfile,
    options?: ApplyProfileOptions & { readonly pendingModelAlias?: string },
  ): Promise<SystemPromptContext> {
    await this.notify.ready;
    const preloadedAgentsMd = await this.workspaceInstructionsSnapshot();
    const fsAvailable = this.environment.isAvailable(['fs']);
    const lease = this.environment.acquire(fsAvailable ? ['fs'] : []);
    const view = new EnvironmentWorkspaceView(lease.environment, {
      workDir: this.workspace.workDir,
      additionalDirs: options?.additionalDirs ?? this.workspace.additionalDirs,
    });
    const env = view.host;
    let base: SystemPromptContext;
    try {
      base = !fsAvailable
        ? {}
        : await prepareSystemPromptContext(
            { fs: lease.environment.fs!, homeDir: env.homeDir },
            view.workDir,
            this.bootstrap.homeDir,
            {
              additionalDirs: view.additionalDirs,
              preloadedAgentsMd,
            },
          );
    } finally {
      lease.dispose();
    }
    const skills = await this.resolveSkillListing(options?.pendingModelAlias);
    const pluginSections = await this.resolvePluginSections();
    const modelName = this.wireModelNameFor(options?.pendingModelAlias);
    return {
      ...base,
      repoMemory: await this.gitMemory.repoBlock(),
      memoryCode: await this.associativeMemory.codeBlock(),
      modelName,
      modelAdaptation: await this.resolveModelAdaptation(modelName),
      cwd: view.workDir,
      osKind: env.osKind,
      shellName: env.shellName,
      shellPath: env.shellPath,
      skills,
      pluginSections,
      skillActive: this.isToolActiveForProfile(profile, 'Skill'),
      productName: (await this.identity.resolved()).displayName,
      replyStyleGuide: this.bootstrap.args.replyStyleGuide,
      notifyUserActive:
        this.notify.enabled && this.isToolActiveForProfile(profile, NOTIFY_USER_TOOL_NAME),
      todoListActive: this.isToolActiveForProfile(profile, TODO_LIST_TOOL_NAME),
      planModeAvailable: this.isToolActiveForProfile(profile, EXIT_PLAN_MODE_TOOL_NAME),
    };
  }

  private async resolveModelAdaptation(wire: string | undefined): Promise<string | undefined> {
    if (wire === undefined) return undefined;
    const cached = this.modelAdaptationCache.get(wire);
    if (cached !== undefined) return cached;
    const loaded = await loadCuratedAdaptation(wire, this.log);
    this.modelAdaptationCache.set(wire, loaded);
    return loaded;
  }

  private wireModelNameFor(pendingModelAlias?: string): string | undefined {
    const alias = this.modelAlias ?? pendingModelAlias;
    if (alias === undefined || alias === '') return undefined;
    return this.resolveModelForThinking(alias)?.name;
  }

  private async workspaceInstructionsSnapshot(): Promise<LoadedAgentsMd> {
    await this.instructions.ready;
    const paths = this.instructions.agentsMdPaths ?? [];
    const content = this.instructions.agentsMd ?? '';
    return {
      content,
      warning: this.instructions.agentsMdWarning,
      paths,
      files: splitAgentsMdFiles(content, paths),
    };
  }

  private isToolActiveForProfile(
    profile: ResolvedAgentProfile,
    name: string,
    source: ToolSource = 'builtin',
  ): boolean {
    const managedDisabled = this.managedPolicy?.policy?.tools?.disabled;
    if (
      managedDisabled !== undefined &&
      !isToolActive({ disallowedTools: managedDisabled }, name, source)
    ) {
      return false;
    }
    return isToolActiveComposed(
      {
        workspaceDisabledTools: this.toolPolicyGate.disabledTools,
        profile,
        global: this.config.get<ToolsConfig>(TOOLS_SECTION),
        sessionDisabledTools: this.sessionToolPolicy.disabledTools(),
      },
      name,
      source,
    );
  }

  private async resolveSkillListing(pendingModelAlias?: string): Promise<string> {
    if (this.frozenSkillListing !== undefined) return this.frozenSkillListing;
    try {
      await this.skillCatalog.ready;
      if (this.skillCatalog.catalog === undefined) return '';
      const model = this.resolveModelForThinking(this.modelAlias ?? pendingModelAlias);
      const capabilities = capabilityOf(model);
      const rawContextWindow = capabilities.max_input_tokens ?? capabilities.max_context_tokens;
      const listing = this.skillCatalog.catalog.getModelSkillListing({
        contextWindowTokens: rawContextWindow > 0 ? rawContextWindow : undefined,
        usage: this.skillCatalog.getUsageSnapshot?.(),
        nowMs: this.skillCatalog.getCatalogWindowMs?.(),
      });
      this.frozenSkillListing = listing;
      return listing;
    } catch (error) {
      this.log.warn('skill listing resolution failed', { error });
      return '';
    }
  }

  private async resolvePluginSections(): Promise<string> {
    if (this.frozenPluginSections !== undefined) return this.frozenPluginSections;
    const sections = await this.plugins.enabledSystemPrompts();
    const parts: string[] = [];
    const skipped: string[] = [];
    let totalBytes = 0;
    for (const section of sections) {
      const block = `<!-- From: plugin ${section.pluginId} -->\n${section.content}`;
      const bytes = Buffer.byteLength(block, 'utf8');
      if (totalBytes + bytes > PLUGIN_SECTIONS_MAX_BYTES) {
        skipped.push(section.pluginId);
        continue;
      }
      totalBytes += bytes;
      parts.push(block);
    }
    if (skipped.length > 0) {
      const newlySkipped = skipped.filter((id) => !this.emittedPluginBudgetWarnings.has(id));
      if (newlySkipped.length > 0) {
        for (const id of newlySkipped) this.emittedPluginBudgetWarnings.add(id);
        void this.dispatcher.dispatch(
          new WarningIssued({
            agentId: this.scopeContext.agentId,
            message:
              `Plugin system-prompt contributions from ${newlySkipped.map((id) => `"${id}"`).join(', ')} ` +
              `were skipped: the aggregate ${PLUGIN_SECTIONS_MAX_BYTES / 1024} KB budget is exhausted.`,
            code: 'plugin-sections-oversized',
          }),
        );
      }
    }
    const resolved = parts.join('\n\n');
    if (this.plugins.hasLoadedSnapshot()) this.frozenPluginSections = resolved;
    return resolved;
  }

  afterConfigDispatch(
    changed: Omit<ProfileUpdateData, 'activeToolNames'>,
    _current: ProfileBindingSnapshot = this.profileState,
  ): void {
    if (changed.modelAlias !== undefined) {
      this.syncTelemetryModelContext(changed.modelAlias);
    }
    if (changed.modelAlias !== undefined || changed.thinkingLevel !== undefined) {
      this.warnAboutAnthropicThinkingEffort();
    }
    this.emitStatusUpdated(changed.modelAlias !== undefined || changed.thinkingLevel !== undefined);
  }

  defaultProfile(): ProfileBindingSnapshot {
    const snapshot = this.data();
    return {
      modelAlias: snapshot.modelAlias,
      profileName: snapshot.profileName,
      thinkingLevel: snapshot.thinkingLevel,
      systemPrompt: snapshot.systemPrompt,
      environmentDisclosure: snapshot.environmentDisclosure,
      renderGeneration: snapshot.renderGeneration,
      agentsMdPaths: snapshot.agentsMdPaths,
      activeToolNames: snapshot.activeToolNames,
      disallowedTools: snapshot.disallowedTools ?? [],
      subagents: snapshot.subagents,
    };
  }

  prepareBindingSnapshot(snapshot: ProfileBindingSnapshot): ProfileBindingSnapshot {
    this.activeProfile = undefined;
    const agentsMdPaths =
      snapshot.agentsMdPaths ?? extractAgentsMdPathsFromSystemPrompt(snapshot.systemPrompt);
    this.agentsMdReminder.seedInjected(agentsMdPaths, this.workspace.workDir);
    return { ...snapshot, agentsMdPaths };
  }

  prepareUpdate(
    changed: ProfileUpdateData,
    current?: ProfileBindingSnapshot,
    activeTools?: readonly string[] | null,
  ): import('./profileOps').ProfileUpdatePlan {
    const { activeToolNames, ...configChanged } = changed;
    if (changed.profileName !== undefined && this.activeProfile?.name !== changed.profileName) {
      this.activeProfile = undefined;
    }
    const names = activeTools === undefined ? activeToolNames : activeTools;
    return {
      config: Object.keys(configChanged).length === 0
        ? undefined
        : this.resolveConfigPayload(configChanged),
      tools: names === undefined
        ? undefined
        : names === null
          ? new ToolsResetActiveTools({ agentId: this.scopeContext.agentId })
          : new ToolsSetActiveTools({ agentId: this.scopeContext.agentId, names: [...names] }),
    };
  }

  async refreshBoundSubagentAllowlist(
    current?: ProfileBindingSnapshot,
  ): Promise<ProfileBindingSnapshot | undefined> {
    if (this.scopeContext.agentId !== MAIN_AGENT_ID || current?.profileName === undefined) return undefined;
    await this.catalog.ready;
    const subagents = this.bindSubagents(current.profileName, current.subagents);
    if (
      subagents?.length !== current.subagents?.length ||
      subagents?.some((name, index) => name !== current.subagents?.[index])
    ) {
      return { ...current, subagents };
    }
    return undefined;
  }

  resolveBinding(
    input: BindAgentInput,
    _current?: ProfileBindingSnapshot,
  ): Promise<ProfileBindingSnapshot> {
    return this.bind(input).then(() => this.data());
  }

  resolveModel(alias: string): ProfileSetModelResult {
    return { model: alias, providerName: this.assertModelAllowed(alias).providerName };
  }

  resolveThinkingLevel(level: string, current?: ProfileBindingSnapshot): string {
    this.assertThinkingEffortSupported(
      level,
      this.tryResolveRawModel(),
      current?.modelAlias ?? '',
    );
    return normalizeRequestedThinkingEffort(level) ?? level;
  }

}

function capabilityOf(model: Model | undefined): ModelCapability {
  if (model === undefined) return UNKNOWN_CAPABILITY;
  const spec = toLlmModelSpec(model);
  const capability = fromLlmModelSpec(spec);
  const pdfIn = model.capabilities?.pdf_in;
  return pdfIn === undefined ? capability : { ...capability, pdf_in: pdfIn };
}

function toLlmModelSpec(model: Model): LlmModelSpec {
  const spec = (model as { readonly spec?: LlmModelSpec }).spec;
  if (spec !== undefined) {
    return {
      ...spec,
      provider: spec.provider || model.providerType || '',
    };
  }
  const capabilities = model.capabilities ?? UNKNOWN_CAPABILITY;
  return {
    provider: model.providerType ?? '',
    name: model.name ?? '',
    capability: toLlmCapability(capabilities),
    thinking: {
      supportEfforts: model.supportEfforts,
      defaultEffort: model.defaultEffort,
      alwaysThinking: model.alwaysThinking,
      adaptiveThinking: model.adaptiveThinking,
    },
    maxContextSize: capabilities.max_context_tokens,
    maxInputSize: capabilities.max_input_tokens,
  };
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentProfileService,
  AgentProfileService,
  ScopeActivation.OnScopeCreated,
  'profile',
);
