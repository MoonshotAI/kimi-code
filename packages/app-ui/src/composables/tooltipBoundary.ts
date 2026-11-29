import type { InjectionKey, Ref } from 'vue';

export const TooltipBoundaryKey: InjectionKey<Ref<HTMLElement | null | undefined>> = Symbol('TooltipBoundary');
