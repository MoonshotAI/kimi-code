import { z } from 'zod';

import { DefaultPermissionModeSchema } from '#/features/permission/agent/permissionMode/configSection';
import { isPlainObject } from '#/app/config/configPure';
import { transformPlainObject } from '#/app/config/toml';
import { HOOK_EVENT_TYPES } from '#/features/externalHooks/internal/types';

import type {
  ManagedHooksPolicy,
  ManagedMcpPolicy,
  ManagedModelsPolicy,
  ManagedPermissionPolicy,
  ManagedPluginsPolicy,
  ManagedPolicy,
  ManagedToolsPolicy,
} from './managedPolicy';

const nonEmptyStringList = z.array(z.string().min(1));

const PolicyFileSchema = z.object({
  models: z
    .object({
      allowed_providers: nonEmptyStringList.optional(),
      allowed_models: nonEmptyStringList.optional(),
      denied_models: nonEmptyStringList.optional(),
    })
    .optional(),
  permission: z
    .object({
      allowed_modes: z.array(DefaultPermissionModeSchema).min(1).optional(),
      allow_managed_rules_only: z.boolean().optional(),
    })
    .optional(),
  hooks: z
    .object({
      allow_managed_only: z.boolean().optional(),
      disabled: z.array(z.enum(HOOK_EVENT_TYPES)).optional(),
    })
    .optional(),
  tools: z
    .object({
      disabled: nonEmptyStringList.optional(),
    })
    .optional(),
  mcp: z
    .object({
      allow_managed_only: z.boolean().optional(),
      allowed_servers: nonEmptyStringList.optional(),
      denied_servers: nonEmptyStringList.optional(),
    })
    .optional(),
  plugins: z
    .object({
      allow_managed_only: z.boolean().optional(),
      allowed_plugins: nonEmptyStringList.optional(),
      denied_plugins: nonEmptyStringList.optional(),
    })
    .optional(),
});

export interface ParsedManagedPolicy {
  readonly policy: ManagedPolicy;
  readonly unknownKeys: readonly string[];
}

function collectUnknownKeys(
  data: Record<string, unknown>,
  shape: Record<string, unknown>,
  prefix = '',
): string[] {
  const unknown: string[] = [];
  for (const [key, value] of Object.entries(data)) {
    const path = prefix.length === 0 ? key : `${prefix}.${key}`;
    const field: unknown = shape[key];
    if (field === undefined) {
      unknown.push(path);
      continue;
    }
    if (!(field instanceof z.ZodOptional) || !isPlainObject(value)) continue;
    const unwrapped: unknown = field.unwrap();
    if (!(unwrapped instanceof z.ZodObject)) continue;
    unknown.push(...collectUnknownKeys(value, unwrapped.shape, path));
  }
  return unknown.toSorted();
}

export function parseManagedPolicy(data: unknown): ParsedManagedPolicy {
  const parsed = PolicyFileSchema.parse(data);
  const unknownKeys = isPlainObject(data) ? collectUnknownKeys(data, PolicyFileSchema.shape) : [];
  return {
    policy: {
      models:
        parsed.models === undefined
          ? {}
          : (transformPlainObject(parsed.models) as ManagedModelsPolicy),
      permission:
        parsed.permission === undefined
          ? {}
          : (transformPlainObject(parsed.permission) as ManagedPermissionPolicy),
      hooks:
        parsed.hooks === undefined ? {} : (transformPlainObject(parsed.hooks) as ManagedHooksPolicy),
      tools:
        parsed.tools === undefined ? {} : (transformPlainObject(parsed.tools) as ManagedToolsPolicy),
      mcp: parsed.mcp === undefined ? {} : (transformPlainObject(parsed.mcp) as ManagedMcpPolicy),
      plugins:
        parsed.plugins === undefined
          ? {}
          : (transformPlainObject(parsed.plugins) as ManagedPluginsPolicy),
    },
    unknownKeys,
  };
}
