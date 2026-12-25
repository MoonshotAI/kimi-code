import { computed, type ComputedRef, type InjectionKey, type Ref } from 'vue';
import type { ChatTurn } from '@moonshot-ai/app-core/client/types';
import { normalizeToolName } from '@moonshot-ai/app-core/lib';
import { turnBlocks } from '../chatTurnRendering';

export interface ThreadStepsContext {
  card: (toolId: string) => boolean;
  live: ComputedRef<boolean>;
}

export const ThreadStepsKey: InjectionKey<ThreadStepsContext> = Symbol('threadSteps');

export function provideThreadSteps(turns: Ref<readonly ChatTurn[]>, working: Ref<boolean>): ThreadStepsContext {
  const latest = computed(() => {
    const ids = new Set<string>();
    for (let index = turns.value.length - 1; index >= 0 && turns.value[index]!.role === 'assistant'; index--) {
      for (const block of turnBlocks(turns.value[index]!)) {
        if (block.kind === 'tool' && normalizeToolName(block.tool.name) === 'turnprogress') ids.add(block.tool.id);
      }
    }
    return ids;
  });
  return { card: (toolId) => latest.value.has(toolId), live: computed(() => working.value) };
}
