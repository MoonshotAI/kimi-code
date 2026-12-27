import { collection } from '#/_base/di/collection';
import { onUnexpectedError } from '#/_base/errors/unexpectedError';
import { UNDO_PROTOCOL_EVENTS } from '#/agent/undo/legacyUndoCheckpoints';
import { EventError, EventErrors } from '#/app/event/errors';
import { EVENT2_REGISTRY, registerEvent2Class, type Event2Class } from '#/app/event/event2';

export interface EventStateContributionRecord {
  readonly events?: readonly Event2Class<any, any>[];
}

export const EventStateContribution = collection<EventStateContributionRecord>('event-state');

export function collectEventClasses(
  records: readonly EventStateContributionRecord[],
): ReadonlyMap<string, Event2Class<any, any>> {
  for (const cls of UNDO_PROTOCOL_EVENTS) {
    registerEvent2Class(cls);
  }
  const events = new Map<string, Event2Class<any, any>>();
  for (const cls of EVENT2_REGISTRY.values()) {
    events.set(cls.type, cls);
  }
  for (const record of records) {
    for (const cls of record.events ?? []) {
      if (events.has(cls.type)) {
        onUnexpectedError(
          new EventError(
            EventErrors.codes.EVENT_DUPLICATE_EVENT,
            `Duplicate event type contributed: '${cls.type}'; keeping the already-folded registration`,
            { details: { type: cls.type } },
          ),
        );
        continue;
      }
      events.set(cls.type, cls);
    }
  }
  return events;
}
