import {
  type IAgentLoopService,
  type IDisposable,
  type IEventBus,
} from '@moonshot-ai/agent-core-v2';

import { LOOP_EMITTED_TYPES } from '#/v2-host';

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
  const subscriptions = LOOP_EMITTED_TYPES.map((type) =>
    bus.subscribe(type, (event) => {
      if (event.agentId === agentId) projector.observe(event, event.time);
    }),
  );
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
      for (const subscription of subscriptions) subscription.dispose();
      unsubscribeState?.();
    },
  };
}
