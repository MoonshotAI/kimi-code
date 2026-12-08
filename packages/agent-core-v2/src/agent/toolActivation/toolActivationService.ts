import { type CollectionView } from '#/_base/di/collection';
import { IInstantiationService, ref, type LiveRef } from '#/_base/di/instantiation';
import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { LifecycleScope } from '#/app/scopes';
import { ScopeActivation, registerScopedService } from '#/_base/di/scope';
import { IEventBus } from '#/app/event/eventBus';
import { IFlagService } from '#/app/flag/flag';
import { IAgentLoopService } from '#/agent/loop/loop';
import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import { isToolActive } from '#/agent/toolPolicy/evaluate';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { SELECT_TOOLS_TOOL_NAME } from '#/features/toolSelect/toolSelect';
import { toolSelectKey } from '#/features/toolSelect/toolSelectOps';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { IAgentStateService } from '#/agent/state/agentState';
import { ISessionToolPolicyGate } from '#/session/sessionToolPolicyGate/sessionToolPolicyGate';
import { IAgentEnvironmentService } from '#/agent/environmentBinding/agentEnvironment';
import type { ToolDescription as Tool } from '@moonshot-ai/core/llm/message';
import type { ToolInfo } from '#/tool/toolContract';

import { IAgentToolActivationService } from './toolActivation';
import { isToolAvailable } from './toolAvailability';

const EMPTY_TOOL_PARAMETERS: Record<string, unknown> = {
  type: 'object',
  properties: {},
};

export function toActiveToolDescriptions(
  entries: readonly ToolInfo[],
  policy: Pick<IAgentToolPolicyService, 'isToolActive' | 'isToolActiveForDisclosure'>,
): readonly Tool[] {
  return entries
    .toSorted((left, right) => left.name.localeCompare(right.name))
    .filter((info) =>
      policy.isToolActive(info.name, info.source) ||
      (info.name === SELECT_TOOLS_TOOL_NAME && policy.isToolActiveForDisclosure(info.name, info.source)),
    )
    .map((info) => ({
      name: info.name,
      description: info.description,
      parameters: structuredClone(info.parameters ?? EMPTY_TOOL_PARAMETERS),
      deferred: info.disclosure === 'deferred' ? true : undefined,
    }));
}

export class AgentToolActivationService extends Service implements IAgentToolActivationService {
  declare readonly _serviceBrand: undefined;

  private readonly registrations = new Map<AgentToolContribution, IDisposable>();

  constructor(
    @IInstantiationService private readonly instantiationService: IInstantiationService,
    @IAgentToolRegistryService private readonly toolRegistry: IAgentToolRegistryService,
    @IAgentLoopService private readonly profile: IAgentLoopService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IAgentStateService private readonly states: IAgentStateService,
    @ISessionToolPolicyGate private readonly toolPolicyGate: ISessionToolPolicyGate,
    @IAgentEnvironmentService private readonly environment: IAgentEnvironmentService,
    @IEventBus eventBus: IEventBus,
    @AgentToolContribution private readonly contributions: CollectionView<AgentToolContribution>,
    @ref(IFlagService) private readonly flags: LiveRef<IFlagService>,
  ) {
    super();
    this._register(
      eventBus.subscribe(AgentStatusUpdated, () => {
        void this.activate();
      }),
    );
    let flagSubscription = toDisposable(() => {});
    const bindFlagSubscription = () => {
      flagSubscription.dispose();
      const currentFlags = this.flags.current;
      flagSubscription =
        currentFlags !== undefined && typeof currentFlags.onDidChangeFlags === 'function'
          ? currentFlags.onDidChangeFlags(() => {
              void this.activate();
            })
          : toDisposable(() => {});
    };
    bindFlagSubscription();
    this._register(this.flags.onDidChange(bindFlagSubscription));
    this._register(
      toDisposable(() => {
        flagSubscription.dispose();
      }),
    );
    this._register(
      this.contributions.onDidChange((change) => {
        this.activateRecords(change.added);
        for (const record of change.removed) {
          this.deactivateRecord(record);
        }
      }),
    );
  }

  activate(): Promise<void> {
    this.activateRecords(this.contributions.items);
    return Promise.resolve();
  }

  activeToolDescriptions(): readonly Tool[] {
    const restored = this.states.get(toolSelectKey).initial;
    return toActiveToolDescriptions(restored ?? this.toolRegistry.list(), this.toolPolicy);
  }

  private activateRecords(records: readonly AgentToolContribution[]): void {
    if (records.length === 0) return;
    const data = this.profile.data();
    const policy = { tools: data.activeToolNames, disallowedTools: data.disallowedTools };
    const disclosurePolicy = { disallowedTools: data.disallowedTools };
    const workspaceVeto = { disallowedTools: this.toolPolicyGate.disabledTools };
    this.instantiationService.invokeFunction((accessor) => {
      for (const record of records) {
        const { id, options } = record;
        const source = options.source ?? 'builtin';
        const allowedByVeto = isToolActive(workspaceVeto, options.name, source);
        const activeByProfile =
          options.name === SELECT_TOOLS_TOOL_NAME
            ? isToolActive(disclosurePolicy, options.name, source)
            : isToolActive(policy, options.name, source);
        if (this.registrations.has(record)) {
          if (
            options.reconcileOnFlagChange === true &&
            (!allowedByVeto || !activeByProfile || !isToolAvailable(options, accessor, this.environment))
          ) {
            this.deactivateRecord(record);
          }
          continue;
        }
        if (this.toolRegistry.resolve(options.name) !== undefined) continue;
        if (!allowedByVeto || !activeByProfile) continue;
        if (!isToolAvailable(options, accessor, this.environment)) continue;
        const tool = accessor.get(id);
        const registration = this.toolRegistry.register(tool, {
          source: options.source,
          disclosure: options.disclosure,
        });
        this.registrations.set(record, registration);
        this._register(registration);
      }
    });
  }

  private deactivateRecord(record: AgentToolContribution): void {
    const registration = this.registrations.get(record);
    if (registration === undefined) return;
    this.registrations.delete(record);
    registration.dispose();
  }
}

registerScopedService(
  LifecycleScope.Agent,
  IAgentToolActivationService,
  AgentToolActivationService,
  ScopeActivation.OnScopeCreated,
  'toolActivation',
);
