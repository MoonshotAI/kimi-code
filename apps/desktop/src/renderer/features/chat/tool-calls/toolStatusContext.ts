import type { InjectionKey, WritableComputedRef } from 'vue';

export const SoleItemOpenKey: InjectionKey<WritableComputedRef<boolean | undefined>> = Symbol('SoleItemOpen');
export const RecoveredToolKey: InjectionKey<() => boolean> = Symbol('RecoveredTool');
export const GroupChildToggleKey: InjectionKey<(headEl: HTMLElement, opening: boolean) => boolean> = Symbol('GroupChildToggle');
