import type { HostEntry } from '@moonshot-ai/agent-core-v2';
import type { z } from 'zod';

import { hostWireObjectSchema } from '../../protocol/rest-hosts';

export const hostWireSchema: z.ZodType<HostEntry, z.input<typeof hostWireObjectSchema>> =
  hostWireObjectSchema.transform((entry) => ({
    host: entry.host,
    name: entry.name,
    enabled: entry.enabled,
    identityFile: entry.identity_file,
    remoteBin: entry.remote_bin,
  }));
