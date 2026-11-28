import type { InjectionKey } from 'vue';
import type { ActivityItem } from '../chatTurnRendering';

export type ActivityRunEntrance = (turnId: string | undefined, items: readonly ActivityItem[]) => boolean;

export const ActivityRunEntranceKey: InjectionKey<ActivityRunEntrance> = Symbol('ActivityRunEntrance');
