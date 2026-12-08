import { z } from 'zod';

import { isoDateTimeSchema } from '@moonshot-ai/agent-core-v2/_base/utils/isoDateTime';

export const cronJobSchema = z.object({
  id: z.string(),
  cron: z.string(),
  prompt: z.string(),
  recurring: z.boolean(),
  created_at: isoDateTimeSchema,
  last_fired_at: isoDateTimeSchema.nullable(),
  next_fire_at: isoDateTimeSchema.nullable(),
  stale: z.boolean(),
});
export type CronJobState = z.infer<typeof cronJobSchema>;

export const cronJobListSchema = z.object({
  jobs: z.array(cronJobSchema),
});
export type CronJobList = z.infer<typeof cronJobListSchema>;

export const cronJobDeletedSchema = z.object({
  deleted: z.literal(true),
});
export type CronJobDeleted = z.infer<typeof cronJobDeletedSchema>;
