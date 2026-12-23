import { z } from 'zod';

import type { IConfigService } from '#/app/config/config';
import { registerConfigSection } from '#/app/config/configSectionContributions';
import { DEFAULT_MAX_CHARS, DEFAULT_MAX_CHARS_LIMIT } from './read';

export const READ_SECTION = 'read';

export const ReadConfigSchema = z.object({
  defaultMaxChars: z.number().int().positive().optional(),
  maxChars: z.number().int().positive().optional(),
});

export type ReadConfig = z.infer<typeof ReadConfigSchema>;

registerConfigSection(READ_SECTION, ReadConfigSchema, { defaultValue: {} });

export function resolveReadLimits(config: IConfigService): { defaultMaxChars: number; maxChars: number } {
  const section = config.get<ReadConfig | undefined>(READ_SECTION);
  const maxChars = section?.maxChars ?? DEFAULT_MAX_CHARS_LIMIT;
  return {
    defaultMaxChars: Math.min(section?.defaultMaxChars ?? DEFAULT_MAX_CHARS, maxChars),
    maxChars,
  };
}
