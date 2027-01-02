import type { IEventService } from '#/app/event/event';
import type { VisibilityClientKind } from '#/app/clientKind/clientKind';

import type { ISessionMetadata, SessionMetaPatch } from './sessionMetadata';
import { SessionMetaUpdated } from './sessionMetaEvents';

export function isUntitled(title: string | undefined): boolean {
  return title === undefined || title.trim().length === 0 || title === 'New Session';
}

export interface PromptVisibilityTarget {
  readonly metadata: ISessionMetadata;
  readonly eventService: IEventService;
  readonly sessionId: string;
  readonly clientKind: VisibilityClientKind | undefined;
}

export async function recordPromptVisibility(target: PromptVisibilityTarget): Promise<void> {
  if (target.clientKind === undefined) return;
  const visibility = await target.metadata
    .addVisibleClients([target.clientKind])
    .catch(() => undefined);
  if (visibility === undefined) return;
  target.eventService.publish(
    new SessionMetaUpdated({
      payload: {
        agentId: 'main',
        sessionId: target.sessionId,
        patch: { visibility },
      },
    }),
  );
}

export function publishPromptMetadata(
  eventService: IEventService,
  sessionId: string,
  patch: SessionMetaPatch,
): void {
  eventService.publish(
    new SessionMetaUpdated({
      payload: {
        agentId: 'main',
        sessionId,
        title: patch.title,
        patch: {
          title: patch.title,
          isCustomTitle: patch.title === undefined ? undefined : false,
          lastPrompt: patch.lastPrompt,
        },
      },
    }),
  );
}
