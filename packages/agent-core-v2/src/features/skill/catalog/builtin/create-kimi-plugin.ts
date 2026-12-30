import { UI_PLUGINS_FLAG_ID } from '#/features/plugin/app/flag';
import { parseSkillText } from '#/features/skill/catalog/parser';
import type { SkillDefinition } from '#/features/skill/catalog/types';

import CREATE_KIMI_PLUGIN_BODY from '../../../../../../../skills/create-kimi-plugin/SKILL.md?raw';

const PSEUDO_PATH = 'builtin://create-kimi-plugin';

const parsed = parseSkillText({
  skillMdPath: '/builtin/skills/create-kimi-plugin.md',
  skillDirName: 'create-kimi-plugin',
  source: 'builtin',
  text: CREATE_KIMI_PLUGIN_BODY,
});

export const CREATE_KIMI_PLUGIN_SKILL: SkillDefinition = {
  ...parsed,
  path: PSEUDO_PATH,
  dir: PSEUDO_PATH,
  metadata: {
    ...parsed.metadata,
    type: parsed.metadata.type ?? 'inline',
  },
  experimentalFlag: UI_PLUGINS_FLAG_ID,
};
