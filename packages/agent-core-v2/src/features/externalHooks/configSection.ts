import { z } from 'zod';

import { registerConfigSection } from '#/app/config/configSectionContributions';
import { isPlainObject, plainObjectToToml, transformPlainObject } from '#/app/config/toml';

import { HOOK_EVENT_TYPES } from './internal/types';

export const HOOKS_SECTION = 'hooks';

export const HookDefSchema = z
  .object({
    event: z.enum(HOOK_EVENT_TYPES),
    matcher: z.string().optional(),
    command: z.string().min(1),
    timeout: z.number().int().min(1).max(600).optional(),
  })
  .strict();

export type HookDefConfig = z.infer<typeof HookDefSchema>;

export const HooksConfigSchema = z.array(HookDefSchema);

export const hooksFromToml = (rawSnake: unknown): unknown => {
  if (!Array.isArray(rawSnake)) return rawSnake;
  return rawSnake.map((hook) => (isPlainObject(hook) ? transformPlainObject(hook) : hook));
};

export const hooksToToml = (value: unknown, _rawSnake: unknown): unknown => {
  if (!Array.isArray(value)) return value;
  return value.map((hook) => (isPlainObject(hook) ? plainObjectToToml(hook, undefined) : hook));
};

function salvageHooksConfig(
  value: unknown,
  report: (message: string) => void,
): unknown {
  if (!Array.isArray(value)) return value;
  const kept: unknown[] = [];
  for (const [index, entry] of value.entries()) {
    const parsed = HookDefSchema.safeParse(entry);
    if (parsed.success) {
      kept.push(entry);
    } else {
      report(`Ignored invalid hook entry at index ${index}: ${parsed.error.message}`);
    }
  }
  return kept;
}

registerConfigSection(HOOKS_SECTION, HooksConfigSchema, {
  fromToml: hooksFromToml,
  toToml: hooksToToml,
  salvageInvalid: salvageHooksConfig,
});
