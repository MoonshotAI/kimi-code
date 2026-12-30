import type { ToolDescription } from '@moonshot-ai/core/llm/message';

import type { IAgentScopeHandle } from '#/_base/di/scope';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ToolsSettled } from '#/agent/loop/turnOps';
import { IAgentPermissionModeService } from '#/agent/permissionMode/permissionMode';
import type { PermissionMode } from '#/agent/permissionPolicy/types';
import { IAgentStateService } from '#/agent/state/agentState';
import { toActiveToolDescriptions } from '#/agent/toolActivation/toolActivationService';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { ToolSelectToolsChanged, toolSelectKey, type ToolSelectTool } from '#/features/toolSelect/toolSelectOps';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { PROJECT_COORDINATOR_TOOL_NAMES, PROJECT_SHARED_TOOL_NAMES } from './coordinatorTools';

const PROJECT_TOOLS: ReadonlySet<string> = new Set([...PROJECT_COORDINATOR_TOOL_NAMES, ...PROJECT_SHARED_TOOL_NAMES]);

export async function makeOrdinaryAgent(agent: IAgentScopeHandle, mode: PermissionMode): Promise<void> {
  const { accessor } = agent;
  const service = accessor.get(IAgentLoopService);
  await service.ready();
  await service.loop.waitForIdle();
  const permission = accessor.get(IAgentPermissionModeService);
  if (permission.mode !== mode) permission.setMode(mode);
  await offerActiveTools(agent);
}

/**
 * Gives the coordinator the tools it may use now and ends what an earlier version or an ordinary session offered beyond them.
 * The other tools stay known to tool selection: taking them out there would only have them added back as new ones in the next turn.
 */
export async function narrowCoordinatorTools(agent: IAgentScopeHandle, isCoordinator: () => boolean): Promise<void> {
  const { accessor } = agent;
  const service = accessor.get(IAgentLoopService);
  await service.ready();
  await service.loop.waitForIdle();
  if (!isCoordinator()) return;
  const active = activeTools(agent);
  const wanted = new Set(active.map((tool) => tool.name));
  const settledTools = service.loop.state.profile.tools ?? [];
  const settled = new Set(settledTools.map((tool) => tool.name));
  const selected = accessor.get(IAgentStateService).get(toolSelectKey);
  const offered = (name: string): boolean => {
    if (selected.initial === undefined) return true;
    const tool = selected.current.find((entry) => entry.name === name);
    return tool !== undefined && !isToLoadFirst(tool, selected.initial);
  };
  const settles = settled.size !== wanted.size
    || [...wanted].some((name) => !settled.has(name))
    || active.some((tool) => lacksInputOf(settledTools.find((entry) => entry.name === tool.name), tool));
  if (settles || [...wanted].some((name) => !offered(name))) await offerActiveTools(agent, false);
}

function activeTools(agent: IAgentScopeHandle): readonly ToolDescription[] {
  const { accessor } = agent;
  return toActiveToolDescriptions(accessor.get(IAgentToolRegistryService).list(), accessor.get(IAgentToolPolicyService));
}

async function offerActiveTools(agent: IAgentScopeHandle, removeOthers = true): Promise<void> {
  const { accessor } = agent;
  const service = accessor.get(IAgentLoopService);
  const dispatcher = accessor.get(IEventDispatcher);
  const registered = accessor.get(IAgentToolRegistryService).list();
  const tools = activeTools(agent);
  service.loop.seedProfile({ ...service.loop.state.profile, tools: [...tools] });
  await dispatcher.dispatch(new ToolsSettled({ agentId: agent.id, tools }));

  const selected = accessor.get(IAgentStateService).get(toolSelectKey);
  const { initial } = selected;
  if (initial === undefined) return;
  const wanted = new Set(tools.map((tool) => tool.name));
  const toAdd = (names: ReadonlySet<string>) => registered
    .filter((tool) => wanted.has(tool.name) && !names.has(tool.name))
    .map((tool) => ({ ...tool, parameters: tool.parameters ?? {}, origin: 'initial' as const }));
  if (removeOthers) {
    const present = new Set(selected.current.map((tool) => tool.name));
    await dispatcher.dispatch(
      new ToolSelectToolsChanged({
        agentId: agent.id,
        added: toAdd(present),
        removed: selected.current.filter((tool) => !wanted.has(tool.name)),
      }),
    );
    return;
  }
  const removed = selected.current.filter((tool) => wanted.has(tool.name)
    && (isToLoadFirst(tool, initial) || lacksInputOf(tool, tools.find((entry) => entry.name === tool.name))));
  const present = new Set(selected.current.filter((tool) => !removed.includes(tool)).map((tool) => tool.name));
  const added = toAdd(present);
  if (added.length === 0 && removed.length === 0) return;
  await dispatcher.dispatch(new ToolSelectToolsChanged({ agentId: agent.id, added, removed }));
}

/** Of the project's own tools: the chat knows the tool from an earlier version, without an input that it has now. */
function lacksInputOf(known: Pick<ToolDescription, 'name' | 'parameters'> | undefined, tool: ToolDescription | undefined): boolean {
  if (known === undefined || tool === undefined || !PROJECT_TOOLS.has(tool.name)) return false;
  const inputs = Object.keys(known.parameters?.['properties'] ?? {});
  return Object.keys(tool.parameters?.['properties'] ?? {}).some((input) => !inputs.includes(input));
}

/** A tool that came at run time is one to load with select_tools, which the coordinator lacks; it gets such a tool in full instead. */
function isToLoadFirst(tool: ToolSelectTool, initial: readonly ToolSelectTool[]): boolean {
  if (tool.origin !== 'runtime' || tool.disclosure === 'deferred') return false;
  return !initial.some((entry) => entry.name === tool.name && entry.disclosure !== 'deferred');
}
