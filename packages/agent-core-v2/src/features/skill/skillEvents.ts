/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { Event2 } from '#/app/event/event2';

export class SkillsChanged extends Event2<{ readonly payload: Record<string, never> }> {
  static override readonly type = 'event.skills.changed';
}
export interface SkillsChanged {
  readonly payload: Record<string, never>;
}

export interface SkillsChangedEvent {
  readonly type: 'event.skills.changed';
}
