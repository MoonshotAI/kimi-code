import type { InjectionKey, Ref } from 'vue';

export const RecoveredToolKey: InjectionKey<() => boolean> = Symbol('RecoveredTool');
export const SoleItemOpenKey: InjectionKey<Ref<boolean | undefined>> = Symbol('SoleItemOpen');
