import { z } from 'zod';

import { allowMissing, noResult } from '../helpers.js';
import type { ServiceContract } from '../types.js';

export const interactionKindSchema = z.enum(['approval', 'question', 'user_tool']);

export const interactionTagsSchema = z.record(z.string(), z.union([z.string(), z.number()]));

export const interactionSchema = z.object({
  id: z.string(),
  kind: interactionKindSchema,
  payload: allowMissing(z.unknown()),
  tags: interactionTagsSchema,
  createdAt: z.number(),
});

export const interactionResolutionSchema = z.object({
  id: z.string(),
  response: allowMissing(z.unknown()),
});

export const sessionInteractionContract = {
  listPending: {
    input: z.tuple([interactionKindSchema.optional()]),
    output: z.array(interactionSchema),
  },
  respond: { input: z.tuple([z.string(), allowMissing(z.unknown())]), output: noResult },
  isRecentlyResolved: { input: z.tuple([z.string()]), output: z.boolean() },
} satisfies ServiceContract;
