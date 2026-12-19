import type { InjectionKey } from 'vue';

export const RecoveredToolKey: InjectionKey<() => boolean> = Symbol('RecoveredTool');
