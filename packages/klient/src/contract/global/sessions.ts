import { z } from 'zod';

import { maybe, pageOf, clientKindSchema, visibilityClientKindSchema } from '../helpers.js';
import type { ServiceContract } from '../types.js';

export const sessionSummarySchema = z.object({
  id: z.string(),
  projectId: z.string(),
  cwd: z.string().optional(),
  additionalDirs: z.array(z.string()).optional(),
  title: z.string().optional(),
  lastPrompt: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  archived: z.boolean(),
  archivedAt: z.number().optional(),
  custom: z.record(z.string(), z.unknown()).optional(),
  lastTurnReason: z.enum(['completed', 'cancelled', 'failed']).optional(),
  clientKind: clientKindSchema.optional(),
  visibility: z.array(visibilityClientKindSchema).optional(),
});

export const sessionListQuerySchema = z.object({
  projectIds: z.array(z.string()).optional(),
  sessionId: z.string().optional(),
  includeArchived: z.boolean().optional(),
  limit: z.number().optional(),
  childOf: z.string().optional(),
  before: z.string().optional(),
  after: z.string().optional(),
  visibility: visibilityClientKindSchema.optional(),
});

export const sessionCountQuerySchema = z.object({
  projectIds: z.array(z.string()).optional(),
  includeArchived: z.boolean().optional(),
  visibility: visibilityClientKindSchema.optional(),
});

export const sessionsContract = {
  listRecent: { input: z.tuple([sessionListQuerySchema]), output: pageOf(sessionSummarySchema) },
  get: { input: z.tuple([z.string()]), output: maybe(sessionSummarySchema) },
  count: { input: z.tuple([sessionCountQuerySchema]), output: z.number() },
} satisfies ServiceContract;
