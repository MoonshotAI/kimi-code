import { computed, inject, type ComputedRef, type InjectionKey } from 'vue';
import type { ToolCall } from '@moonshot-ai/app-core/client/types';
import type { BrowserToolContext } from './browserToolPresentation';

export const BrowserToolContextKey: InjectionKey<ComputedRef<ReadonlyMap<ToolCall, BrowserToolContext>>> =
  Symbol('BrowserToolContext');

export function useBrowserToolContext(tool: () => ToolCall): ComputedRef<BrowserToolContext> {
  const contexts = inject(BrowserToolContextKey, undefined);
  return computed(() => contexts?.value.get(tool()) ?? {});
}
