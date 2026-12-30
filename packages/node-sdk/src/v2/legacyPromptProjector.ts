import {
  AgentLoopEvent,
  type IAgentLoopService,
  type IDisposable,
  type IEventBus,
} from '@moonshot-ai/agent-core-v2';

import {
  createPromptLifecycleProjector,
  type ProjectedPromptLifecycleEvent,
} from './promptLifecycle';

export type ProjectedPromptEvent = ProjectedPromptLifecycleEvent;

export interface LegacyPromptProjectorOptions {
  readonly agentId: string;
  readonly loop?: IAgentLoopService;
  readonly onEvent: (event: ProjectedPromptEvent) => void;
}

export interface LegacyPromptProjector extends IDisposable {
  seed(): void;
}

export function subscribeLegacyPromptEvents(
  bus: IEventBus,
  options: LegacyPromptProjectorOptions,
): LegacyPromptProjector {
  const { agentId, loop, onEvent } = options;
  const projector = createPromptLifecycleProjector({ agentId, loop, onEvent });
  const subscription = bus.subscribe(AgentLoopEvent, (envelope) => {
    if (envelope.agentId !== agentId) return;
    projector.observe(envelope.event, envelope.time);
  });
  const machine = loop?.loop;
  const unsubscribeState = typeof machine?.onDidChangeState === 'function'
    ? machine.onDidChangeState(() => {
        if (!machine.state.resetting) projector.seed();
      })
    : undefined;
  projector.seed();
  return {
    seed: () => projector.seed(),
    dispose: () => {
      projector.dispose();
      subscription.dispose();
      unsubscribeState?.();
    },
  };
}
