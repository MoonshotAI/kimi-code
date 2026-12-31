import { type CollectionView } from '#/_base/di/collection';
import { IInstantiationService } from '#/_base/di/instantiation';
import { toDisposable, type IDisposable } from '#/_base/di/lifecycle';
import { Service } from '#/_base/di/service';
import { IAgentToolPolicyService } from '#/features/permission/agent/toolPolicy/toolPolicy';
import { IAgentToolExecutorService } from '#/agent/toolExecutor/toolExecutor';
import { SELECT_TOOLS_TOOL_NAME } from '#/features/toolSelect/toolSelect';
import { toolSelectKey } from '#/features/toolSelect/toolSelectOps';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { AgentToolContribution } from '#/agent/toolRegistry/toolContribution';
import { IAgentStateService } from '#/agent/state/agentState';
import type { ToolDescription as Tool } from '@moonshot-ai/core/llm/message';
import type { ToolInfo } from '#/tool/toolContract';

import { IAgentToolActivationService } from './toolActivation';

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
    @IAgentToolExecutorService private readonly toolExecutor: IAgentToolExecutorService,
    @IAgentToolPolicyService private readonly toolPolicy: IAgentToolPolicyService,
    @IAgentStateService private readonly states: IAgentStateService,
    @AgentToolContribution private readonly contributions: CollectionView<AgentToolContribution>,
  ) {
    super();
    this._register(
      this.contributions.onDidChange((change) => {
        this.activateRecords(change.added);
        for (const record of change.removed) {
          this.deactivateRecord(record);
        }
      }),
    );
    this._register(
      toDisposable(() => {
        for (const registration of this.registrations.values()) registration.dispose();
        this.registrations.clear();
      }),
    );
    this.activateRecords(this.contributions.items);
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
    this.instantiationService.invokeFunction((accessor) => {
      for (const record of records) {
        if (this.registrations.has(record)) continue;
        const { id, options } = record;
        if (this.toolRegistry.resolve(options.name) !== undefined) continue;
        const tool = accessor.get(id);
        if (options.deprecated === true) {
          this.registrations.set(record, this.toolExecutor.registerRetiredTool(tool));
          continue;
        }
        const registration = this.toolRegistry.register(tool, {
          source: options.source,
          disclosure: options.disclosure,
        });
        this.registrations.set(record, registration);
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
