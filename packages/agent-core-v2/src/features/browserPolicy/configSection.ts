import { z } from 'zod';

import { registerConfigSection } from '#/app/config/configSectionContributions';

import { BrowserModeSchema } from './browserPolicy';

export const BROWSER_SECTION = 'browser';

export const BrowserConfigSchema = z
  .object({
    mode: BrowserModeSchema.optional(),
    agentControl: z.boolean().optional(),
    subagentControl: z.boolean().optional(),
  })
  .strict();

export type BrowserConfig = z.infer<typeof BrowserConfigSchema>;

registerConfigSection(BROWSER_SECTION, BrowserConfigSchema);
