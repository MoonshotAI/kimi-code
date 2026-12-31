import type { Scope } from '#/_base/di/scope';
import { IEventService } from '#/app/event/event';
import { SessionMetaUpdated } from '#/session/sessionMetadata/sessionMetaEvents';

export function publishSessionUpdated(core: Scope, sessionId: string): void {
  core.accessor
    .get(IEventService)
    .publish(new SessionMetaUpdated({ payload: { agentId: 'main', sessionId, patch: {} } }));
}
