/* oxlint-disable typescript-eslint/no-unsafe-declaration-merging -- Event2 class+payload-interface declaration merging is the sanctioned event-declaration idiom. */
import { z } from 'zod';

import type { CronJobOrigin } from '#/agent/contextMemory/types';
import type { CronExecutionModel } from './cronExecution';
import type { CronTask } from '#/features/cron/cronTask';
import { Event2 } from '#/app/event/event2';

export interface CronModelState {
  readonly tasks: Map<string, CronTask>;
  readonly ledger: CronExecutionModel;
  readonly forkNotice: { reminderPending: boolean };
}

const cronTaskSchema = z.object({
  id: z.string(),
  cron: z.string(),
  prompt: z.string(),
  createdAt: z.number(),
  recurring: z.boolean().optional(),
  lastFiredAt: z.number().optional(),
  tags: z.record(z.string(), z.string()).optional(),
});

const cronAddSchema = z.object({ task: cronTaskSchema });
const cronDeleteSchema = z.object({ ids: z.array(z.string()), reason: z.enum(['cancelled', 'one_shot_fired', 'expired']).optional(), endedAt: z.number().optional() });
const cronCursorSchema = z.object({ id: z.string(), lastFiredAt: z.number() });

export interface CronAddPayload {
  readonly task: CronTask;
}

export class CronAdd extends Event2<CronAddPayload> {
  static override readonly type = 'cron.add';
  static override readonly durable = true;
  static override readonly schema = cronAddSchema;
}
export interface CronAdd extends CronAddPayload {}

export interface CronDeletePayload {
  readonly ids: readonly string[];
  readonly reason?: 'cancelled' | 'one_shot_fired' | 'expired';
  readonly endedAt?: number;
}

export class CronDelete extends Event2<CronDeletePayload> {
  static override readonly type = 'cron.delete';
  static override readonly durable = true;
  static override readonly schema = cronDeleteSchema;
}
export interface CronDelete extends CronDeletePayload {}

export interface CronCursorPayload {
  readonly id: string;
  readonly lastFiredAt: number;
}

export class CronCursor extends Event2<CronCursorPayload> {
  static override readonly type = 'cron.cursor';
  static override readonly durable = true;
  static override readonly schema = cronCursorSchema;
}
export interface CronCursor extends CronCursorPayload {}

export interface CronFiredPayload {
  readonly origin: CronJobOrigin;
  readonly prompt: string;
}

export class CronFired extends Event2<CronFiredPayload> {
  static override readonly type = 'cron.fired';
  static override readonly observable = true;
}
export interface CronFired extends CronFiredPayload {}

export interface CronFiredEvent extends CronFiredPayload {
  readonly type: 'cron.fired';
}
