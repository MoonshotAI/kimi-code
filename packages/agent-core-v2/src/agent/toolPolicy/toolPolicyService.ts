import type { CollectionView } from '#/_base/di/collection';
import { IInstantiationService } from '#/_base/di/instantiation';
import { Disposable } from '#/_base/di/lifecycle';
import { ProfileError, ProfileErrors } from '#/agent/profile/profile';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import { IAgentLoopService } from '#/agent/loop/loop';
import { IAgentScopeContext } from '#/agent/scopeContext/scopeContext';
import { isToolAvailable } from '#/agent/toolActivation/toolAvailability';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { rejectToolCall } from '#/agent/toolExecutor/toolResult';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { IConfigService } from '#/app/config/config';
import { blockedErrorMessage, IManagedPolicyService } from '#/app/managedPolicy/managedPolicy';
import { ISessionProjectService } from '#/features/project/projectSession';
import { COORDINATOR_TOOLS, coordinatorToolRefusal } from '#/features/project/coordinatorTools';
import { PROJECT_EXCLUDED_TOOLS } from '#/features/project/projectTypes';
import { withThreadProjectTools } from '#/features/project/threadToolNames';
import { MAIN_AGENT_ID } from '#/session/agentLifecycle/agentLifecycle';
import { ISessionToolPolicy } from '#/session/sessionToolPolicy/sessionToolPolicy';
import { ISessionToolPolicyGate } from '#/session/sessionToolPolicyGate/sessionToolPolicyGate';
import { SELECT_TOOLS_TOOL_NAME } from '#/features/toolSelect/toolSelect';
import { toolSelectKey } from '#/features/toolSelect/toolSelectOps';
import { IAgentStateService } from '#/agent/state/agentState';
import { isMcpToolName, type ToolSource } from '#/tool/toolContract';

import { TOOLS_SECTION, type ToolsConfig } from './configSection';
import { isToolActive, isToolActiveComposed, type ToolActivationPolicy } from './evaluate';
import { IAgentToolPolicyService } from './toolPolicy';

const COORDINATOR_TOOL_NAMES: readonly string[] = [...COORDINATOR_TOOLS];

export class AgentToolPolicyService extends Disposable implements IAgentToolPolicyService {
  declare readonly _serviceBrand: undefined;
  private globalPolicy: ToolsConfig | undefined;

  constructor(
    @IAgentLoopService private readonly profile: IAgentLoopService,
    @IConfigService private readonly config: IConfigService,
    @ISessionToolPolicy private readonly sessionToolPolicy: ISessionToolPolicy,
    @ISessionToolPolicyGate private readonly toolPolicyGate: ISessionToolPolicyGate,
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @IAgentToolExecutorService toolExecutor: IAgentToolExecutorService,
    @IInstantiationService private readonly instantiationService: IInstantiationService,
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @AgentToolContribution private readonly contributions: CollectionView<AgentToolContribution>,
    @IManagedPolicyService private readonly managedPolicy: IManagedPolicyService,
    @IAgentStateService private readonly states: IAgentStateService,
  ) {
    super();
    this.globalPolicy = this.config.get<ToolsConfig | undefined>(TOOLS_SECTION);
    this._register(
      this.config.onDidSectionChange((event) => {
        if (event.domain !== TOOLS_SECTION) return;
        this.globalPolicy = this.config.get<ToolsConfig | undefined>(TOOLS_SECTION);
      }),
    );
    this._register(toolExecutor.registerHook({
      starting: (context) => {
        const name = context.call.name;
        const source = this.toolRegistry.listReferences().find((entry) => entry.name === name)?.source ?? 'builtin';
        if (this.isManagedDisabled(name, source)) {
          return rejectToolCall(context, {
            output: blockedErrorMessage(`tool "${name}" is disabled`),
            isError: true,
          });
        }
        const byUser = context.context.origin === 'shellCommand';
        const active = name === SELECT_TOOLS_TOOL_NAME
          ? this.isToolActiveForDisclosure(name, source)
          : this.isToolActive(name, source) || (byUser && this.isActiveApartFromProject(name, source));
        if (active) return undefined;
        const text = this.projectAgent() === 'coordinator' && this.isProjectExcluded(name, source)
          ? coordinatorToolRefusal(name)
          : `Tool "${name}" is disabled by the active tool policy`;
        return rejectToolCall(context, { output: text, isError: true });
      },
    }));
  }

  isToolSupported(name: string, source: ToolSource = 'builtin'): boolean {
    if (source !== 'builtin') return true;
    const contribution = this.contributions.items.find((entry) => entry.options.name === name);
    if (contribution === undefined) return true;
    const { when, requiredEnvironmentCapabilities } = contribution.options;
    if (when === undefined && requiredEnvironmentCapabilities === undefined) return true;
    return this.instantiationService.invokeFunction((accessor) =>
      isToolAvailable(contribution.options, accessor, this.environment),
    );
  }

  private isManagedDisabled(name: string, source: ToolSource): boolean {
    const disabled = this.managedPolicy?.policy?.tools?.disabled;
    return disabled !== undefined && !isToolActive({ disallowedTools: disabled }, name, source);
  }

  /** Undefined outside a project. */
  private projectAgent(): 'coordinator' | 'other' | undefined {
    try {
      const projectId = this.instantiationService.invokeFunction((accessor) =>
        accessor.get(ISessionProjectService).projectId,
      );
      if (projectId === undefined) return undefined;
      const agentId = this.instantiationService.invokeFunction((accessor) =>
        accessor.get(IAgentScopeContext).agentId,
      );
      return agentId === MAIN_AGENT_ID ? 'coordinator' : 'other';
    } catch {
      return undefined;
    }
  }

  private isProjectExcluded(name: string, source: ToolSource): boolean {
    const agent = this.projectAgent();
    if (agent === 'coordinator') return !COORDINATOR_TOOLS.has(name);
    return agent === 'other' && !isToolActive({ disallowedTools: PROJECT_EXCLUDED_TOOLS }, name, source);
  }

  isToolRetired(name: string, source: ToolSource = 'builtin'): boolean {
    if (source !== 'builtin') return false;
    return this.contributions.items.some(
      (entry) => entry.options.name === name && entry.options.deprecated === true,
    );
  }

  isToolActive(name: string, source: ToolSource = 'builtin'): boolean {
    if (this.isProjectExcluded(name, source)) return false;
    // A chat stores the tools of its profile when it is created; the coordinator gets those of the running version,
    // and a thread the project's own tools of the running version.
    const agent = this.projectAgent();
    const allowed = agent === 'coordinator' ? COORDINATOR_TOOL_NAMES : agent === 'other' ? withThreadProjectTools(this.profile.data().activeToolNames) : undefined;
    return this.isActiveApartFromProject(name, source, allowed);
  }

  private isActiveApartFromProject(name: string, source: ToolSource, allowed?: readonly string[]): boolean {
    if (this.isToolRetired(name, source)) {
      if (this.isToolDenied(name, source)) return false;
      return this.states.get(toolSelectKey).initial?.some((tool) => tool.name === name) === true;
    }
    if (!this.isToolSupported(name, source)) return false;
    const profile = this.profile.data();
    return this.isActiveForProfileApartFromProject(
      {
        tools: allowed ?? profile.activeToolNames,
        disallowedTools: profile.disallowedTools,
      },
      name,
      source,
    );
  }

  isToolDenied(name: string, source: ToolSource = isMcpToolName(name) ? 'mcp' : 'builtin'): boolean {
    const deniedBy = (list: readonly string[] | undefined): boolean =>
      list !== undefined && !isToolActive({ disallowedTools: list }, name, source);
    return (
      deniedBy(this.managedPolicy?.policy?.tools?.disabled) ||
      this.isProjectExcluded(name, source) ||
      deniedBy(this.toolPolicyGate.disabledTools) ||
      deniedBy(this.profile.data().disallowedTools) ||
      deniedBy(this.globalPolicy?.disabled) ||
      deniedBy(this.sessionToolPolicy.disabledTools())
    );
  }

  getPolicyFingerprint(): string {
    const profile = this.profile.data();
    const projectAgent = this.projectAgent();
    return JSON.stringify([
      this.managedPolicy?.policy?.tools?.disabled,
      projectAgent === 'coordinator' ? [...COORDINATOR_TOOLS] : projectAgent && PROJECT_EXCLUDED_TOOLS,
      this.toolPolicyGate.disabledTools,
      profile.activeToolNames,
      profile.disallowedTools,
      this.globalPolicy?.enabled,
      this.globalPolicy?.disabled,
      this.sessionToolPolicy.disabledTools(),
    ].map((names) => names === undefined ? null : [...new Set(names)].toSorted()));
  }

  isToolActiveForDisclosure(name: string, source: ToolSource = 'builtin'): boolean {
    if (this.isToolRetired(name, source)) return false;
    if (this.isManagedDisabled(name, source)) return false;
    if (this.isProjectExcluded(name, source)) return false;
    if (!this.isToolSupported(name, source)) return false;
    const profile = this.profile.data();
    return isToolActiveComposed(
      {
        workspaceDisabledTools: this.toolPolicyGate.disabledTools,
        profile: { disallowedTools: profile.disallowedTools },
        global: this.globalPolicy,
        sessionDisabledTools: this.sessionToolPolicy.disabledTools(),
      },
      name,
      source,
    );
  }

  isToolActiveForProfile(
    profile: ToolActivationPolicy,
    name: string,
    source: ToolSource = 'builtin',
  ): boolean {
    return !this.isProjectExcluded(name, source) && this.isActiveForProfileApartFromProject(profile, name, source);
  }

  private isActiveForProfileApartFromProject(
    profile: ToolActivationPolicy,
    name: string,
    source: ToolSource,
  ): boolean {
    if (this.isToolRetired(name, source)) return false;
    if (this.isManagedDisabled(name, source)) return false;
    if (!this.isToolSupported(name, source)) return false;
    return isToolActiveComposed(
      {
        workspaceDisabledTools: this.toolPolicyGate.disabledTools,
        profile,
        global: this.globalPolicy,
        sessionDisabledTools: this.sessionToolPolicy.disabledTools(),
      },
      name,
      source,
    );
  }

  async setSessionDisabledTools(names: readonly string[]): Promise<void> {
    if (this.profile.data().profileName === undefined) {
      throw new ProfileError(
        ProfileErrors.codes.PROFILE_NOT_BOUND,
        'Cannot set session disabled tools: agent profile is not bound',
      );
    }
    await this.sessionToolPolicy.setDisabledTools(names);
  }
}
