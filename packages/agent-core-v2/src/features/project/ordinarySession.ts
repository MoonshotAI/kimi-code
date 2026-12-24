import type { IAgentScopeHandle } from '#/_base/di/scope';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ToolsSettled } from '#/agent/loop/turnOps';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import { IAgentStateService } from '#/agent/state/agentState';
import { toActiveToolDescriptions } from '#/agent/toolActivation/toolActivationService';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { ToolSelectToolsChanged, toolSelectKey } from '#/features/toolSelect/toolSelectOps';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { COORDINATOR_TOOLS } from './coordinatorTools';

export async function makeOrdinaryAgent(agent: IAgentScopeHandle, mode: PermissionMode): Promise<void> {
  const { accessor } = agent;
  const service = accessor.get(IAgentLoopService);
  await service.ready();
  await service.loop.waitForIdle();
  const permission = accessor.get(IAgentPermissionModeService);
  if (permission.mode !== mode) permission.setMode(mode);
  await offerActiveTools(agent);
}

/** Ends what an earlier version or an ordinary session offered to the coordinator beyond the tools it may use. */
export async function narrowCoordinatorTools(agent: IAgentScopeHandle, isCoordinator: () => boolean): Promise<void> {
  const service = agent.accessor.get(IAgentLoopService);
  await service.ready();
  await service.loop.waitForIdle();
  const isTooMuch = ({ name }: { readonly name: string }): boolean => !COORDINATOR_TOOLS.has(name);
  const selected = agent.accessor.get(IAgentStateService).get(toolSelectKey);
  const offered = [...(service.loop.state.profile.tools ?? []), ...(selected.initial === undefined ? [] : selected.current)];
  if (isCoordinator() && offered.some(isTooMuch)) await offerActiveTools(agent);
}

async function offerActiveTools(agent: IAgentScopeHandle): Promise<void> {
  const { accessor } = agent;
  const service = accessor.get(IAgentLoopService);
  const dispatcher = accessor.get(IEventDispatcher);
  const registered = accessor.get(IAgentToolRegistryService).list();
  const tools = toActiveToolDescriptions(registered, accessor.get(IAgentToolPolicyService));
  service.loop.seedProfile({ ...service.loop.state.profile, tools: [...tools] });
  await dispatcher.dispatch(new ToolsSettled({ agentId: agent.id, tools }));

  const selected = accessor.get(IAgentStateService).get(toolSelectKey);
  if (selected.initial === undefined) return;
  const wanted = new Set(tools.map((tool) => tool.name));
  const present = new Set(selected.current.map((tool) => tool.name));
  await dispatcher.dispatch(
    new ToolSelectToolsChanged({
      agentId: agent.id,
      added: registered
        .filter((tool) => wanted.has(tool.name) && !present.has(tool.name))
        .map((tool) => ({ ...tool, parameters: tool.parameters ?? {}, origin: 'initial' as const })),
      removed: selected.current.filter((tool) => !wanted.has(tool.name)),
    }),
  );
}
