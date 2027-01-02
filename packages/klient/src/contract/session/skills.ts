import type {
  Camelize,
  SkillDescriptor as KapSkillDescriptor,
} from '@moonshot-ai/kap-server/contract';
import { z } from 'zod';

import type { ServiceContract } from '../types.js';

export const skillSummarySchema = z.object({
  name: z.string(),
  description: z.string(),
  path: z.string(),
  source: z.enum(['project', 'user', 'extra', 'builtin']),
  workspaceDir: z.string().optional(),
  type: z.string().optional(),
  disableModelInvocation: z.boolean().optional(),
  isSubSkill: z.boolean().optional(),
  scopes: z.array(z.enum(['tui', 'web'])).optional(),
  argumentNames: z.array(z.string()).optional(),
}) satisfies z.ZodType<Camelize<KapSkillDescriptor>>;

export const sessionSkillCatalogContract = {
  list: { input: z.tuple([]), output: z.array(skillSummarySchema) },
} satisfies ServiceContract;
