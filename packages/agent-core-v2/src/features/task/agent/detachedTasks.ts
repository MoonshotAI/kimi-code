import type { IAgentScopeHandle } from '#/_base/di/scope';

import { IAgentTaskService } from './task';
import type { AgentTaskInfo, AgentTaskKind } from './types';

export interface DetachedTaskRef {
  readonly service: IAgentTaskService;
  readonly task: AgentTaskInfo;
}

export function collectDetachedTaskRefs(
  handles: readonly IAgentScopeHandle[],
  options?: { readonly excludeKinds?: readonly AgentTaskKind[] },
): DetachedTaskRef[] {
  const exclude = options?.excludeKinds === undefined ? undefined : new Set<string>(options.excludeKinds);
  const refs: DetachedTaskRef[] = [];
  const seenServices = new Map<IAgentTaskService, Set<string>>();
  for (const handle of handles) {
    const service = tryGetTaskService(handle);
    if (service === undefined) continue;
    let serviceSeen = seenServices.get(service);
    if (serviceSeen === undefined) {
      serviceSeen = new Set<string>();
      seenServices.set(service, serviceSeen);
    }
    for (const task of service.list(true)) {
      if (task.detached !== true) continue;
      if (exclude?.has(task.kind)) continue;
      if (serviceSeen.has(task.taskId)) continue;
      serviceSeen.add(task.taskId);
      refs.push({ service, task });
    }
  }
  return refs;
}

export function requestDetachedTaskStop(
  refs: readonly DetachedTaskRef[],
  reason: string,
  onError: (error: unknown) => void,
): void {
  for (const ref of refs) {
    void ref.service.stop(ref.task.taskId, reason).catch(onError);
  }
}

function tryGetTaskService(handle: IAgentScopeHandle): IAgentTaskService | undefined {
  try {
    return handle.accessor.get(IAgentTaskService);
  } catch {
    return undefined;
  }
}
