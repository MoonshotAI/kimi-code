import { z } from 'zod';

import {
  type EnvBindings,
  envBindings,
  stripEnvBoundFields,
  type IConfigService,
} from '#/app/config/config';
import { registerConfigSection } from '#/app/config/configSectionContributions';

import {
  type PermissionConfig,
  PermissionConfigSchema,
  permissionFromToml,
  permissionToToml,
} from './permissionConfig';
import type { PermissionRule } from './permissionRules';
import { PermissionRuleSchema } from './permissionRuleSchema';

export const PERMISSION_SECTION = 'permission';

export const PersistedPermissionRuleSchema = PermissionRuleSchema.extend({
  scope: z.enum(['project', 'user']).default('user'),
});

export function readUserPermissionRules(config: IConfigService): readonly PermissionRule[] {
  const rules = config.get<PermissionConfig | undefined>(PERMISSION_SECTION)?.rules ?? [];
  return rules.filter((rule) => rule.scope === 'project' || rule.scope === 'user');
}

export const DANGEROUS_COMMAND_GUARD_ENV = 'KIMI_CODE_DANGEROUS_COMMAND_GUARD';

function parseDangerousCommandGuardEnv(raw: string): boolean | undefined {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return undefined;
}

export const permissionEnvBindings: EnvBindings<PermissionConfig> = envBindings(
  PermissionConfigSchema,
  {
    dangerousCommandGuard: {
      env: DANGEROUS_COMMAND_GUARD_ENV,
      parse: parseDangerousCommandGuardEnv,
    },
  },
);

export const stripPermissionEnv = stripEnvBoundFields(permissionEnvBindings);

export function isDangerousCommandGuardEnabled(config: IConfigService): boolean {
  return (
    config.get<PermissionConfig | undefined>(PERMISSION_SECTION)?.dangerousCommandGuard ?? true
  );
}

registerConfigSection(PERMISSION_SECTION, PermissionConfigSchema, {
  fromToml: permissionFromToml,
  toToml: permissionToToml,
  env: permissionEnvBindings,
  stripEnv: stripPermissionEnv,
});
