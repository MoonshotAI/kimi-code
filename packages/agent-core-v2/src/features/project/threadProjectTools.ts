import type { IAgentScopeHandle } from '#/_base/di/scope';
import { IAgentLoopService } from '#/agent/loop/loop';
import { ToolsSettled } from '#/agent/loop/turnOps';
import { IAgentStateService } from '#/agent/state/agentState';
import { toActiveToolDescriptions } from '#/agent/toolActivation/toolActivationService';
import { IAgentToolPolicyService } from '#/agent/toolPolicy/toolPolicy';
import { IAgentToolRegistryService } from '#/agent/toolRegistry/toolRegistry';
import { ToolSelectToolsChanged, toolSelectKey } from '#/features/toolSelect/toolSelectOps';
import { IEventDispatcher } from '#/state/eventDispatcher';

import { FORMER_THREAD_TOOL_NAMES, THREAD_PROJECT_TOOL_NAMES } from './threadToolNames';

/** Adds the project's own tools that a thread of an earlier version lacks to the tools its next turn offers, and takes away only those that no longer exist. */
export async function offerThreadProjectTools(agent: IAgentScopeHandle): Promise<void> {
  const { accessor } = agent;
  const service = accessor.get(IAgentLoopService);
  const stored = service.loop.state.profile.tools ?? [];
  const isFormer = ({ name }: { readonly name: string }): boolean => FORMER_THREAD_TOOL_NAMES.includes(name);
  const baseline = stored.filter((tool) => !isFormer(tool));
  const present = new Set(baseline.map((tool) => tool.name));
  const registered = accessor.get(IAgentToolRegistryService).list();
  const missing = toActiveToolDescriptions(registered, accessor.get(IAgentToolPolicyService)).filter(
    (tool) => THREAD_PROJECT_TOOL_NAMES.includes(tool.name) && !present.has(tool.name),
  );
  if (missing.length === 0 && baseline.length === stored.length) return;
  const dispatcher = accessor.get(IEventDispatcher);
  const tools = [...baseline, ...missing];
  service.loop.seedProfile({ ...service.loop.state.profile, tools });
  await dispatcher.dispatch(new ToolsSettled({ agentId: agent.id, tools }));

  const selected = accessor.get(IAgentStateService).get(toolSelectKey);
  if (selected.initial === undefined) return;
  const isMissing = (name: string): boolean => missing.some((entry) => entry.name === name);
  // A tool that came at run time is one to load with select_tools first; the thread gets it in full instead.
  const removed = selected.current.filter((tool) => isFormer(tool) || (isMissing(tool.name) && tool.origin === 'runtime'));
  const kept = new Set(selected.current.filter((tool) => !removed.includes(tool)).map((tool) => tool.name));
  const added = registered
    .filter((tool) => isMissing(tool.name) && !kept.has(tool.name))
    .map((tool) => ({ ...tool, parameters: tool.parameters ?? {}, origin: 'initial' as const }));
  if (added.length > 0 || removed.length > 0) {
    await dispatcher.dispatch(new ToolSelectToolsChanged({ agentId: agent.id, added, removed }));
  }
}
