import type { CollectionView } from '#/_base/di/collection';
import { IInstantiationService } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { ILogService } from '#/_base/log/log';
import { IAgentAgentsMdReminderService } from '#/agent/agentsMdReminder/agentsMdReminder';
import { IAgentChangeNotifierService } from '#/agent/changeNotifier/changeNotifier';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import type { LoopControl } from '#/agent/loop/loopControlConfig';
import type { ResolvedAgentProfile, SystemPromptContext } from '#/agent/profile/profile';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { IAgentStateService } from '#/agent/state/agentState';
import { IAgentIdentity } from '#/app/agentIdentity/agentIdentity';
import { DEFAULT_AGENT_PROFILE_NAME } from '#/app/agentProfileCatalog/agentProfileCatalog';
import {
    BUILTIN_AGENT_PROFILE_SOURCE_ID,
    IBuiltinAgentProfileLoader,
} from '#/app/agentProfileCatalog/builtinAgentProfileLoader';
import { IBootstrapService } from '#/app/bootstrap/bootstrap';
import { IConfigService } from '#/app/config/config';
import { ManagedPolicyErrors } from '#/app/managedPolicy/errors';
import {
    blockedErrorMessage,
    IManagedPolicyService,
    modelPolicyViolation,
    type ManagedModelsPolicy,
} from '#/app/managedPolicy/managedPolicy';
import {
    IModelSystemPromptService,
    type ModelSystemPrompt,
} from '#/app/modelSystemPrompt/modelSystemPrompt';
import { IPluginService } from '#/features/plugin/app/plugin';
import { EnvironmentWorkspaceView } from '#/environment/environmentWorkspaceView';
import { Error2, ErrorCodes } from '#/errors';
import { fromLlmModelSpec, UNKNOWN_CAPABILITY, type ModelCapability } from '#/features/providerCatalog/catalog/capability';
import { type Model } from '#/features/providerCatalog/catalog/model/catalog';
import type { ModelsSection } from '#/features/providerCatalog/catalog/model/model';
import { type ModelOverrides } from '#/features/providerCatalog/catalog/model/model.types';
import {
    drivesThinkingThroughTraits,
    requiresStrictThinkingValidation,
    type ThinkingConfig,
} from '#/features/providerCatalog/catalog/model/thinking';
import {
    DEFAULT_MODEL_SECTION,
    MODELS_SECTION,
    THINKING_SECTION,
} from '#/features/providerCatalog/config/configSection';
import { IProviderDiscoveryService } from '#/features/providerCatalog/config/discovery';
import { ISessionSkillCatalog } from '#/features/skill/session/skillCatalog';
import { ISessionAgentProfileCatalog } from '#/session/sessionAgentProfileCatalog/sessionAgentProfileCatalog';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { ISessionInstructionsProvider } from '#/session/sessionInstructions/instructionsProvider';
import { ISessionSnapshotService } from '#/session/sessionSnapshot/sessionSnapshot';
import { ISessionToolPolicy } from '#/session/sessionToolPolicy/sessionToolPolicy';
import { ISessionToolPolicyGate } from '#/session/sessionToolPolicyGate/sessionToolPolicyGate';
import { ISessionWorkspaceContext } from '#/session/workspaceContext/workspaceContext';
import { defineState } from '#/state/state';
import type { ToolSource } from '#/tool/toolContract';
import type { LlmSampling, ThinkingEffort } from '@moonshot-ai/core/llm/request';
import type { InitializedLlmRequestPart } from '@moonshot-ai/core/llm/requester';
import {
    modelSupportsThinkingEffort,
    normalizeRequestedThinkingEffort,
    resolveForcedThinkingEffort,
    resolveThinkingEffortForModel,
    resolveThinkingKeep,
} from '@moonshot-ai/core/llm/thinking';

import { TOOLS_SECTION, type ToolsConfig } from '#/agent/toolPolicy/configSection';
import { findInactiveToolPatterns, isToolActive, isToolActiveComposed, literalToolNames, type InactiveToolPattern } from '#/agent/toolPolicy/evaluate';
import { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import {
    renderAgentProfilePrompt,
    rootDelegationExtras,
    subagentAllowlistFor,
    withoutDelegatingTargets,
} from '#/app/agentProfileCatalog/profile-shared';
import { ITelemetryService } from '#/app/telemetry/telemetry';
import { ISessionNotify } from '#/features/notify/sessionNotify';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { IEventDispatcher } from '#/state/eventDispatcher';
import {
    extractAgentsMdPathsFromSystemPrompt,
    prepareSystemPromptContext,
    splitAgentsMdFiles,
    type LoadedAgentsMd,
} from './context';
import {
    type ApplyProfileOptions,
    type BindAgentInput,
    IAgentProfileService,
    type ProfileBindingSnapshot,
    type ProfileData,
    ProfileError, ProfileErrors,
    type ProfileModelContext,
    type ProfileServiceOptions,
    type ProfileSetModelResult,
    type ProfileUpdateData
} from './profile';
import {
    profileManagedFallbackWarningsKey,
    ToolsResetActiveTools,
    ToolsSetActiveTools,
    WarningIssued,
    type ConfigUpdatePayload,
} from './profileOps';

import { IProviderCatalogService } from '#/features/providerCatalog/catalog/providerCatalogService';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';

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
  private defaultBinding: ProfileBindingSnapshot | undefined;

  private activeProfile: ResolvedAgentProfile | undefined;

  private frozenSkillListing: string | undefined;
  private frozenPluginSections: string | undefined;

  constructor(
    @IEventDispatcher private readonly dispatcher: IEventDispatcher,
    @ITelemetryService private readonly telemetry: ITelemetryService,
    @IConfigService private readonly config: IConfigService,
    @IProviderCatalogService private readonly modelCatalog: IProviderCatalogService,
    @IProviderCatalogService private readonly protocolAdapters: IProviderCatalogService,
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
    @AgentToolContribution private readonly toolContributions: CollectionView<AgentToolContribution>,
    @IBuiltinAgentProfileLoader private readonly builtinProfiles: IBuiltinAgentProfileLoader,
    @IAgentScopeContext private readonly scopeContext: IAgentScopeContext,
    @IAgentStateService private readonly states: IAgentStateService,
    @IPluginService private readonly plugins: IPluginService,
    @IAgentIdentity private readonly identity: IAgentIdentity,
    @IAgentAgentsMdReminderService private readonly agentsMdReminder: IAgentAgentsMdReminderService,
    @IProviderDiscoveryService private readonly discovery: IProviderDiscoveryService,
    @IInstantiationService private readonly instantiation: IInstantiationService,
    @IManagedPolicyService private readonly managedPolicy: IManagedPolicyService,
    @ISessionSnapshotService private readonly sessionSnapshots: ISessionSnapshotService,
    @ILogService private readonly log: ILogService,
    @IModelSystemPromptService private readonly modelSystemPrompt?: IModelSystemPromptService,
  ) {
    super();
    this.states.contributeState(profileAgentsMdWarningKey);
    this.states.contributeState(profileEmittedThinkingEffortWarningsKey);
    this.states.contributeState(profileEmittedToolPatternWarningsKey);
    this.states.contributeState(profileEmittedPluginBudgetWarningsKey);
    this.configure({});
    this._register(
      this.config.onDidSectionChange(({ domain }) => {
        if (domain === TOOLS_SECTION) {
          this.publishToolPatternWarnings();
        }
      }),
    );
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
        : this.resolveConfigPayload(configChanged, current),
      tools: names === undefined
        ? undefined
        : names === null
          ? new ToolsResetActiveTools({ agentId: this.scopeContext.agentId })
          : new ToolsSetActiveTools({ agentId: this.scopeContext.agentId, names: [...names] }),
    };
  }

  applyBindingSnapshot(snapshot: ProfileBindingSnapshot): ProfileBindingSnapshot {
    this.defaultBinding = this.prepareBindingSnapshot(snapshot);
    this.afterConfigDispatch({
      modelAlias: snapshot.modelAlias,
      profileName: snapshot.profileName,
      thinkingLevel: snapshot.thinkingLevel,
      systemPrompt: snapshot.systemPrompt,
      environmentDisclosure: snapshot.environmentDisclosure,
      agentsMdPaths: this.defaultBinding.agentsMdPaths,
      disallowedTools: snapshot.disallowedTools ?? [],
    }, this.defaultBinding);
    return this.defaultBinding;
  }

  prepareBindingSnapshot(snapshot: ProfileBindingSnapshot): ProfileBindingSnapshot {
    this.activeProfile = undefined;
    const agentsMdPaths =
      snapshot.agentsMdPaths ?? extractAgentsMdPathsFromSystemPrompt(snapshot.systemPrompt);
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

  defaultProfile(): ProfileBindingSnapshot {
    if (this.defaultBinding !== undefined) return this.defaultBinding;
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

  bind(input: BindAgentInput): Promise<ProfileBindingSnapshot> {
    return this.bindInternal(input, this.defaultBinding, true);
  }

  resolveBinding(
    input: BindAgentInput,
    current?: ProfileBindingSnapshot,
  ): Promise<ProfileBindingSnapshot> {
    return this.bindInternal(input, current, false);
  }

  private async bindInternal(
    input: BindAgentInput,
    current: ProfileBindingSnapshot | undefined,
    updateDefault: boolean,
  ): Promise<ProfileBindingSnapshot> {
    await this.catalog.ready;
    await this.identity.resolved();
    this.assertBindable(input.profile, current?.profileName);
    const profile = this.catalog.get(input.profile);
    if (profile === undefined) {
      const available = this.catalog.list().map((p) => p.name).join(', ');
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
    const modelSystemPrompt = (await this.acceptsModelSystemPrompt(profile))
      ? await this.resolveModelSystemPrompt(alias)
      : undefined;
    const context = {
      ...(await this.buildSystemPromptContext(profile)),
      builtinInstructions: modelSystemPrompt?.systemPrompt,
    };
    this.assertBindable(profile.name, current?.profileName);
    const rendered = renderAgentProfilePrompt(profile, context);
    this.trackModelSystemPromptApplied(alias, modelSystemPrompt);
    this.activeProfile = profile;
    this.cacheAgentsMdWarning(context);
    const thinkingLevel = this.resolveThinkingEffort(
      input.thinking ?? (current?.profileName !== undefined ? current.thinkingLevel : undefined),
      model,
    );
    const snapshot: ProfileBindingSnapshot = {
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
    if (updateDefault) {
      this.defaultBinding = snapshot;
      this.afterConfigDispatch({
        modelAlias: alias,
        profileName: profile.name,
        thinkingLevel,
        systemPrompt: rendered.text,
        disallowedTools: profile.disallowedTools ?? [],
      }, snapshot);
    }
    this.seedAgentsMdReminder(context);
    await this.seedChangeNotifierBeliefs(context);
    this.publishAgentsMdWarning();
    this.publishToolPatternWarnings(profile);
    return snapshot;
  }

  resolveModel(alias: string): ProfileSetModelResult {
    return { model: alias, providerName: this.assertModelAllowed(alias).providerName };
  }

  async resolveModelSwitchPrompt(
    alias: string,
    current: ProfileBindingSnapshot,
  ): Promise<ProfileUpdateData | undefined> {
    try {
      const profile =
        current.profileName === undefined ? undefined : this.catalog.get(current.profileName);
      if (profile === undefined || !(await this.acceptsModelSystemPrompt(profile))) return undefined;
      const next = await this.resolveModelSystemPrompt(alias);
      const context = {
        ...(await this.buildSystemPromptContext(profile)),
        builtinInstructions: next?.systemPrompt,
      };
      const rendered = renderAgentProfilePrompt(profile, context);
      if (
        rendered.builtinInstructions !== undefined &&
        current.systemPrompt.startsWith(`${rendered.builtinInstructions}\n\n`)
      ) {
        return undefined;
      }
      this.trackModelSystemPromptApplied(alias, next);
      this.seedAgentsMdReminder(context);
      await this.seedChangeNotifierBeliefs(context);
      return {
        systemPrompt: rendered.text,
        environmentDisclosure: rendered.environment,
        agentsMdPaths: context.agentsMdPaths ?? [],
      };
    } catch (error) {
      this.log.warn('failed to re-render the system prompt for a model switch', { error });
      return undefined;
    }
  }

  private async acceptsModelSystemPrompt(profile: ResolvedAgentProfile): Promise<boolean> {
    return (
      this.modelSystemPrompt?.enabled === true &&
      this.scopeContext.agentId === MAIN_AGENT_ID &&
      profile.name === DEFAULT_AGENT_PROFILE_NAME &&
      this.catalog.inspect(profile.name)?.sourceId === BUILTIN_AGENT_PROFILE_SOURCE_ID &&
      (await this.identity.resolved()).displayName === this.bootstrap.args.displayName?.trim()
    );
  }

  private async resolveModelSystemPrompt(modelAlias: string): Promise<ModelSystemPrompt | undefined> {
    const model = this.resolveModelForThinking(modelAlias);
    return model === undefined ? undefined : this.modelSystemPrompt?.resolveForModel(model);
  }

  private trackModelSystemPromptApplied(
    modelAlias: string,
    applied: ModelSystemPrompt | undefined,
  ): void {
    if (applied === undefined) return;
    this.telemetry.track2('model_system_prompt_applied', {
      model: modelAlias,
      ...(applied.configVersion === undefined ? {} : { config_version: applied.configVersion }),
    });
  }

  resolveThinkingLevel(level: string, current?: ProfileBindingSnapshot): string {
    this.assertThinkingEffortSupported(
      level,
      this.tryResolveRawModel(current?.modelAlias),
      current?.modelAlias ?? '',
    );
    return normalizeRequestedThinkingEffort(level) ?? level;
  }

  private assertThinkingEffortSupported(
    requested: string,
    model: Model | undefined,
    modelAlias: string,
  ): void {
    const normalized = normalizeRequestedThinkingEffort(requested);
    if (normalized === undefined || this.supportsThinkingEffort(normalized, model)) return;
    const efforts = model?.spec.thinking?.supportEfforts ?? [];
    const supported = efforts.length === 0 ? 'off' : ['off', ...efforts].join(', ');
    throw new ProfileError(
      ProfileErrors.codes.MODEL_CONFIG_INVALID,
      `Thinking effort "${requested}" is not supported by model "${modelAlias}". Supported efforts: ${supported}.`,
    );
  }

  getModel(snapshot: ProfileBindingSnapshot = this.profileState): string {
    return snapshot.modelAlias ?? '';
  }

  useProfile(profile: ResolvedAgentProfile, context: SystemPromptContext): ProfileUpdateData {
    this.activeProfile = profile;
    const rendered = renderAgentProfilePrompt(profile, context);
    return {
      profileName: profile.name,
      systemPrompt: rendered.text,
      environmentDisclosure: rendered.environment,
      agentsMdPaths: context.agentsMdPaths ?? [],
      disallowedTools: profile.disallowedTools ?? [],
      activeToolNames: profile.tools,
    };
  }

  async applyProfile(
    profile: ResolvedAgentProfile,
    options?: ApplyProfileOptions,
  ): Promise<ProfileUpdateData> {
    const context = await this.buildSystemPromptContext(profile, options);
    const changed = this.useProfile(profile, context);
    this.seedAgentsMdReminder(context);
    await this.seedChangeNotifierBeliefs(context);
    this.cacheAgentsMdWarning(context);
    this.publishAgentsMdWarning();
    this.publishToolPatternWarnings(profile);
    return changed;
  }

  private seedAgentsMdReminder(context: SystemPromptContext): void {
    this.agentsMdReminder.seedInjected(
      context.agentsMdPaths ?? [],
      context.cwd ?? this.sessionContext.cwd,
    );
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

  data(snapshot: ProfileBindingSnapshot = this.profileState): ProfileData {
    const model = this.tryResolveRawModel(snapshot.modelAlias);
    return {
      modelAlias: snapshot.modelAlias,
      modelCapabilities: model === undefined ? UNKNOWN_CAPABILITY : fromLlmModelSpec(model.spec),
      profileName: snapshot.profileName,
      thinkingLevel: this.thinkingLevelFor(snapshot),
      systemPrompt: snapshot.systemPrompt,
      agentsMdPaths: snapshot.agentsMdPaths,
      activeToolNames: snapshot.activeToolNames === undefined ? undefined : [...snapshot.activeToolNames],
      disallowedTools: [...(snapshot.disallowedTools ?? [])],
      subagents: snapshot.subagents === undefined ? undefined : [...snapshot.subagents],
      environmentDisclosure: snapshot.environmentDisclosure,
      renderGeneration: snapshot.renderGeneration,
    };
  }

  getEffectiveThinkingLevel(snapshot: ProfileBindingSnapshot = this.profileState): ThinkingEffort {
    return this.resolveThinkingState(this.tryResolveRawModel(snapshot.modelAlias), snapshot).effective;
  }

  resolveModelContext(snapshot: ProfileBindingSnapshot = this.profileState): ProfileModelContext {
    const modelAlias = snapshot.modelAlias;
    if (modelAlias === undefined) throw new Error2(ErrorCodes.MODEL_NOT_CONFIGURED, 'Model not set');
    const model = this.assertModelAllowed(modelAlias);
    const loopControl = this.config.get<LoopControl>('loopControl');
    return {
      modelAlias,
      model: model.spec,
      maxOutputSize: model.maxOutputSize,
      alwaysThinking: model.spec.thinking?.alwaysThinking || undefined,
      thinkingLevel: this.resolveThinkingState(model, snapshot).effective,
      reservedContextSize: loopControl?.reservedContextSize,
      compactionTriggerRatio: loopControl?.compactionTriggerRatio,
      compactionMaxAttempts: loopControl?.compactionMaxAttempts,
    };
  }

  resolveRequestParams(snapshot: ProfileBindingSnapshot = this.profileState): InitializedLlmRequestPart {
    const model = this.tryResolveRawModel(snapshot.modelAlias);
    const thinking = this.resolveThinkingState(model, snapshot);
    const thinkingConfig = this.config.get<ThinkingConfig>(THINKING_SECTION);
    const overrides = this.config.get<ModelOverrides>('modelOverrides');
    const stream = overrides?.stream;
    if (stream !== undefined && typeof stream !== 'boolean') {
      throw new Error2(
        ErrorCodes.CONFIG_INVALID,
        `modelOverrides.stream must be a boolean, got ${JSON.stringify(stream)}.`,
      );
    }
    const sampling: LlmSampling = {
      temperature: overrides?.temperature,
      topP: overrides?.topP,
    };
    return {
      ...(stream === undefined ? {} : { protocol: { stream } }),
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

  getModelCapabilities(snapshot: ProfileBindingSnapshot = this.profileState): ModelCapability {
    const model = this.tryResolveRawModel(snapshot.modelAlias);
    return model === undefined ? UNKNOWN_CAPABILITY : fromLlmModelSpec(model.spec);
  }

  getModelProviderType(
    alias?: string,
    snapshot: ProfileBindingSnapshot = this.profileState,
  ): string | undefined {
    const effective = alias ?? snapshot.modelAlias ?? this.config.get<string>('defaultModel');
    return this.resolveModelForThinking(effective)?.providerType;
  }

  getMaxOutputSize(snapshot: ProfileBindingSnapshot = this.profileState): number | undefined {
    return this.tryResolveRawModel(snapshot.modelAlias)?.maxOutputSize;
  }

  hasModel(snapshot: ProfileBindingSnapshot = this.profileState): boolean {
    return snapshot.modelAlias !== undefined;
  }

  isRunnable(snapshot: ProfileBindingSnapshot = this.profileState): boolean {
    return snapshot.profileName !== undefined && this.hasModel(snapshot);
  }

  hasProvider(snapshot: ProfileBindingSnapshot = this.profileState): boolean {
    return this.tryResolveRawModel(snapshot.modelAlias) !== undefined;
  }

  getSystemPrompt(snapshot: ProfileBindingSnapshot = this.profileState): string {
    return snapshot.systemPrompt;
  }

  getActiveToolNames(snapshot: ProfileBindingSnapshot = this.profileState): readonly string[] | undefined {
    return snapshot.activeToolNames;
  }

  private resolveConfigPayload(
    changed: Omit<ProfileUpdateData, 'activeToolNames'>,
    current: ProfileBindingSnapshot = this.profileState,
  ): ConfigUpdatePayload {
    const payload: ConfigUpdatePayload = { agentId: this.scopeContext.agentId };
    if (changed.modelAlias !== undefined) payload.modelAlias = changed.modelAlias;
    if (changed.profileName !== undefined) payload.profileName = changed.profileName;
    if (changed.thinkingLevel !== undefined || changed.modelAlias !== undefined) {
      const model = this.resolveModelForThinking(changed.modelAlias ?? current.modelAlias);
      const requested = changed.thinkingLevel ??
        (current.modelAlias === undefined ? undefined : current.thinkingLevel);
      payload.thinkingEffort = this.resolveThinkingEffort(requested, model);
    }
    if (changed.systemPrompt !== undefined) {
      payload.systemPrompt = changed.systemPrompt;
      if (changed.environmentDisclosure !== undefined) {
        payload.environmentDisclosure = changed.environmentDisclosure;
      }
    }
    if (changed.agentsMdPaths !== undefined) payload.agentsMdPaths = [...changed.agentsMdPaths];
    if (changed.disallowedTools !== undefined) payload.disallowedTools = [...changed.disallowedTools];
    return payload;
  }

  afterConfigDispatch(
    changed: Omit<ProfileUpdateData, 'activeToolNames'>,
    current: ProfileBindingSnapshot = this.profileState,
  ): void {
    if (changed.modelAlias !== undefined) {
      this.syncTelemetryModelContext(changed.modelAlias, current);
    }
    if (changed.modelAlias !== undefined || changed.thinkingLevel !== undefined) {
      this.warnAboutAnthropicThinkingEffort(current);
    }
    this.emitStatusUpdated(
      changed.modelAlias !== undefined || changed.thinkingLevel !== undefined,
      current,
    );
  }

  private syncTelemetryModelContext(
    modelAlias: string | undefined,
    current: ProfileBindingSnapshot,
  ): void {
    if (modelAlias === undefined) return;
    const model = this.tryResolveRawModel(current.modelAlias);
    this.telemetry.setContext({
      model: modelAlias,
      provider_type: model?.providerType ?? model?.protocol,
      protocol: model?.protocol,
    });
  }

  private warnAboutAnthropicThinkingEffort(current: ProfileBindingSnapshot): void {
    try {
      const model = this.tryResolveRawModel(current.modelAlias);
      if (model?.protocol !== 'anthropic') return;
      const effort = this.getEffectiveThinkingLevel(current);
      if (effort === 'on' || effort === 'off') return;

      let code: string;
      let message: string;
      let knownEfforts = '';
      const efforts = model.spec.thinking?.supportEfforts?.filter((value) => value.length > 0);
      if (efforts === undefined || efforts.length === 0 || efforts.includes(effort)) return;
      knownEfforts = efforts.join(',');
      code = 'anthropic-thinking-effort-not-listed';
      message = `Thinking effort "${effort}" is not listed for model "${model.spec.name}" (known: ${efforts.join(', ')}). The configured value will be sent unchanged to the Anthropic-compatible backend.`;

      const key = [code, model.id, model.spec.name, effort, knownEfforts].join('\u0000');
      if (this.emittedThinkingEffortWarnings.has(key)) return;
      this.emittedThinkingEffortWarnings.add(key);
      void this.dispatcher.dispatch(new WarningIssued({ agentId: this.scopeContext.agentId, code, message }));
    } catch {
    }
  }

  private emitStatusUpdated(
    includeThinkingEffort = false,
    current: ProfileBindingSnapshot = this.profileState,
  ): void {
    const custom = this.optionsValue.emitStatusUpdated;
    if (custom !== undefined) {
      custom();
      return;
    }
    if (current.modelAlias === undefined) return;
    const model = this.tryResolveRawModel(current.modelAlias);
    const maxContextTokens = model?.spec.maxInputSize ?? model?.spec.maxContextSize;
    void this.dispatcher.dispatch(
      new AgentStatusUpdated({
        agentId: this.scopeContext.agentId,
        model: current.modelAlias,
        thinkingEffort: includeThinkingEffort
          ? this.getEffectiveThinkingLevel(current)
          : undefined,
        maxContextTokens:
          maxContextTokens !== undefined && maxContextTokens > 0 ? maxContextTokens : undefined,
      }),
    );
  }

  republishStatus(current: ProfileBindingSnapshot = this.profileState): void {
    this.emitStatusUpdated(true, current);
  }

  private get profileState(): ProfileBindingSnapshot {
    return this.defaultBinding ?? { thinkingLevel: 'off', systemPrompt: '', renderGeneration: 0 };
  }

  private get modelAlias(): string | undefined {
    return this.profileState.modelAlias;
  }

  private get profileName(): string | undefined {
    return this.profileState.profileName;
  }

  private thinkingLevelFor(snapshot: ProfileBindingSnapshot): ThinkingEffort {
    const model = this.tryResolveRawModel(snapshot.modelAlias);
    if (snapshot.thinkingLevel === 'off' && model?.spec.thinking?.alwaysThinking === true) {
      return this.resolveThinkingEffort(snapshot.thinkingLevel, model);
    }
    return snapshot.thinkingLevel as ThinkingEffort;
  }

  private resolveThinkingState(
    model: Model | undefined,
    snapshot: ProfileBindingSnapshot = this.profileState,
  ): {
    readonly effective: ThinkingEffort;
    readonly forced: ThinkingEffort | undefined;
  } {
    const base = this.thinkingLevelFor(snapshot);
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
      model?.spec,
      this.strictThinkingValidation(model),
    );
  }

  private supportsThinkingEffort(effort: ThinkingEffort, model: Model | undefined): boolean {
    return modelSupportsThinkingEffort(effort, model?.spec, this.strictThinkingValidation(model));
  }

  private tryResolveRawModel(alias = this.modelAlias): Model | undefined {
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

  private assertBindable(requested: string, current = this.profileName): void {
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
    for (const contribution of this.toolContributions.items) known.add(contribution.options.name);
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
    options?: ApplyProfileOptions,
  ): Promise<SystemPromptContext> {
    await this.notify.ready;
    const organizationInstructions =
      (await this.sessionSnapshots.get('organizationInstructions')) ?? undefined;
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
    const skills = await this.resolveSkillListing();
    const pluginSections = await this.resolvePluginSections();
    return {
      ...base,
      cwd: view.workDir,
      osKind: env.osKind,
      shellName: env.shellName,
      shellPath: env.shellPath,
      skills,
      pluginSections,
      organizationInstructions,
      skillActive: this.isToolActiveForProfile(profile, 'Skill'),
      productName: (await this.identity.resolved()).displayName,
      replyRendering: this.bootstrap.args.replyRendering,
    };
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

  private async resolveSkillListing(): Promise<string> {
    if (this.frozenSkillListing !== undefined) return this.frozenSkillListing;
    try {
      await this.skillCatalog.ready;
      const listing = this.skillCatalog.catalog.getModelSkillListing();
      this.frozenSkillListing = listing;
      return listing;
    } catch {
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
}
