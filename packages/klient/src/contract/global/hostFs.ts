import type {
  FsBrowseResponse as KapFsBrowseResponse,
  FsHomeResponse as KapFsHomeResponse,
} from '@moonshot-ai/kap-server/contract';
import { z } from 'zod';

import type { ServiceContract } from '../types.js';

export const fsBrowseEntrySchema = z.object({
  name: z.string().min(1),
  path: z.string().min(1),
  is_dir: z.literal(true),
});

export const fsBrowseResponseSchema = z.object({
  path: z.string().min(1),
  parent: z.string().min(1).nullable(),
  entries: z.array(fsBrowseEntrySchema),
}) satisfies z.ZodType<KapFsBrowseResponse>;

export const fsHomeResponseSchema = z.object({
  home: z.string().min(1),
  recent_roots: z.array(z.string().min(1)),
}) satisfies z.ZodType<KapFsHomeResponse>;

export const hostFsContract = {
  browse: { input: z.tuple([z.string().optional()]), output: fsBrowseResponseSchema },
  home: { input: z.tuple([]), output: fsHomeResponseSchema },
} satisfies ServiceContract;
