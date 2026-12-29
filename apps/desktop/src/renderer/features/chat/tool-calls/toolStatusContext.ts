import type { InjectionKey, WritableComputedRef } from 'vue';

export const SoleItemOpenKey: InjectionKey<WritableComputedRef<boolean | undefined>> = Symbol('SoleItemOpen');
export const RecoveredToolKey: InjectionKey<() => boolean> = Symbol('RecoveredTool');
