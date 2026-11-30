import type { InjectionKey, Ref } from 'vue';

export interface TooltipBoundaryElement {
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number };
}

export const TooltipBoundaryKey: InjectionKey<Ref<TooltipBoundaryElement | null | undefined>> = Symbol('TooltipBoundary');
