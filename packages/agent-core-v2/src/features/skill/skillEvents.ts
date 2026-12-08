/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { Event2 } from '#/app/event/event2';

export interface SkillsChangedPayload {
  readonly workspaceId?: string;
}

export class SkillsChanged extends Event2<{ readonly payload: SkillsChangedPayload }> {
  static override readonly type = 'event.skills.changed';
}
export interface SkillsChanged {
  readonly payload: SkillsChangedPayload;
}

export interface SkillsChangedEvent {
  readonly type: 'event.skills.changed';
  readonly workspaceId?: string;
}
