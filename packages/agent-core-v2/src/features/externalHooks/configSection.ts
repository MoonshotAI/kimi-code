import { registerConfigSection } from '#/app/config/configSectionContributions';

import { HooksConfigSchema, hooksFromToml, hooksToToml } from './hookConfig';

export const HOOKS_SECTION = 'hooks';

registerConfigSection(HOOKS_SECTION, HooksConfigSchema, {
  fromToml: hooksFromToml,
  toToml: hooksToToml,
});
