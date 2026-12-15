/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { z } from 'zod';

import { AgentStatusUpdated } from '#/features/usage/agent/usageEvents';
import { AgentEvent2, Event2 } from '#/app/event/event2';
import { defineState } from '#/state/state';

import type { TowerWakePause } from './wakeBackoff';

const towerModeEnterSchema = z.object({
  agentId: z.string(),
  sessionId: z.string().optional(),
});

export class TowerModeEnter extends AgentEvent2<z.infer<typeof towerModeEnterSchema>> {
  static override readonly type = 'tower_mode.enter';
  static override readonly durable = true;
  static override readonly schema = towerModeEnterSchema;
}
export interface TowerModeEnter {
  readonly agentId: string;
  readonly sessionId?: string;
}

const towerModeExitSchema = z.object({ agentId: z.string() });

export class TowerModeExit extends AgentEvent2<z.infer<typeof towerModeExitSchema>> {
  static override readonly type = 'tower_mode.exit';
  static override readonly durable = true;
  static override readonly schema = towerModeExitSchema;
}
export interface TowerModeExit {
  readonly agentId: string;
}

export interface TowerInboxSentPayload {
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly messageId?: string;
  readonly file?: string;
  readonly sentAt?: string;
  readonly missionId?: string;
}

export class TowerInboxSent extends Event2<TowerInboxSentPayload> {
  static override readonly type = 'tower.inbox.sent';
  static override readonly observable = true;
}
export interface TowerInboxSent extends TowerInboxSentPayload {}

export const towerKey = defineState('tower', () => false).replayable({
  schema: z.boolean(),
})
  .on(TowerModeEnter, (_s, e, ctx) => {
    ctx.emit(new AgentStatusUpdated({ agentId: e.agentId, towerMode: true }));
    return true;
  })
  .on(TowerModeExit, (_s, e, ctx) => {
    ctx.emit(new AgentStatusUpdated({ agentId: e.agentId, towerMode: false }));
    return false;
  });

export const towerOwnerKey = defineState('tower.owner', () => undefined as string | undefined)
  .replayable({
    schema: z.string().optional(),
  })
  .on(TowerModeEnter, (_s, e) => e.sessionId)
  .on(TowerModeExit, () => undefined);

const towerWakePauseSchema = z.object({
  reason: z.enum(['overloaded', 'quota_exhausted']),
  overloadFailures: z.number().int().nonnegative(),
  quotaFailures: z.number().int().nonnegative(),
  until: z.number().optional(),
});

const towerWakePauseChangedSchema = z.object({
  agentId: z.string(),
  pause: towerWakePauseSchema.optional(),
});

export class TowerWakePauseChanged extends AgentEvent2<z.infer<typeof towerWakePauseChangedSchema>> {
  static override readonly type = 'tower.wake_pause_changed';
  static override readonly durable = true;
  static override readonly schema = towerWakePauseChangedSchema;
}
export interface TowerWakePauseChanged {
  readonly agentId: string;
  readonly pause?: TowerWakePause;
}

export interface TowerWakePauseState {
  readonly pause?: TowerWakePause;
}

export const towerWakePauseKey = defineState('tower.wakePause', (): TowerWakePauseState => ({ pause: undefined }))
  .replayable({
    schema: z.object({ pause: towerWakePauseSchema.optional() }),
  })
  .on(TowerWakePauseChanged, (s, e) => {
    s.pause = e.pause;
  })
  .on(TowerModeExit, (s) => {
    s.pause = undefined;
  });
