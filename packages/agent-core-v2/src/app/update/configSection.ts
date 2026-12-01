import { z } from 'zod';

import { registerConfigSection } from '#/app/config/configSectionContributions';

export const UPDATE_CHANNEL_SECTION = 'updateChannel';

export const UpdateChannelConfigSchema = z.enum(['stable', 'canary', 'enterprise']);

export type UpdateChannelConfig = z.infer<typeof UpdateChannelConfigSchema>;

registerConfigSection(UPDATE_CHANNEL_SECTION, UpdateChannelConfigSchema);
