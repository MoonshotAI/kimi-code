import { z } from 'zod';

import { parseBooleanEnv } from '#/_base/utils/env';
import { type EnvBindings, envBindings, stripEnvBoundFields } from '#/app/config/config';
import { registerConfigSection } from '#/app/config/configSectionContributions';

export const TOWER_SECTION = 'tower';
export const TOWER_RESUME_AFTER_QUOTA_ENV = 'KIMI_CODE_TOWER_RESUME_AFTER_QUOTA';

export const TowerConfigSchema = z.object({
  resumeAfterQuota: z.boolean().optional(),
});

export type TowerConfig = z.infer<typeof TowerConfigSchema>;

export const towerEnvBindings: EnvBindings<TowerConfig> = envBindings(TowerConfigSchema, {
  resumeAfterQuota: { env: TOWER_RESUME_AFTER_QUOTA_ENV, parse: parseBooleanEnv },
});

export const stripTowerEnv = stripEnvBoundFields(towerEnvBindings);

registerConfigSection(TOWER_SECTION, TowerConfigSchema, {
  defaultValue: { resumeAfterQuota: true },
  env: towerEnvBindings,
  stripEnv: stripTowerEnv,
});
