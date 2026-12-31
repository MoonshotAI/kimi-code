import { z } from 'zod';

import type { IConfigService } from '#/app/config/config';
import { registerConfigSection } from '#/app/config/configSectionContributions';

export const CLOUD_INSTRUCTIONS_SECTION = 'cloudInstructions';
const CloudInstructionsConfigSchema = z.boolean().optional();

registerConfigSection(CLOUD_INSTRUCTIONS_SECTION, CloudInstructionsConfigSchema, {
  defaultValue: true,
});

export function cloudInstructionsEnabled(config: IConfigService): boolean {
  return config.get<z.infer<typeof CloudInstructionsConfigSchema>>(CLOUD_INSTRUCTIONS_SECTION) !== false;
}
