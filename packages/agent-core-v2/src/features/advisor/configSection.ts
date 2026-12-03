import { z } from 'zod';

import { type ConfigDiagnostic } from '#/app/config/config';
import { registerConfigSection } from '#/app/config/configSectionContributions';
import { isPlainObject, plainObjectToToml } from '#/app/config/toml';

import { ADVISOR_SECTION } from './advisor';

export const AdvisorConfigSchema = z.object({
  enabled: z.boolean().optional(),
  model: z.string().min(1).optional(),
  effort: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
});

export const advisorToToml = (value: unknown, rawSnake: unknown): unknown => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  return plainObjectToToml(value as Record<string, unknown>, rawSnake);
};

const KNOWN_EFFORTS: ReadonlySet<string> = new Set([
  'off',
  'on',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
]);

function collectAdvisorDiagnostics(rawSection: unknown): readonly ConfigDiagnostic[] {
  if (!isPlainObject(rawSection)) return [];
  const effort = rawSection['effort'];
  if (effort === undefined || effort === null) return [];
  if (typeof effort !== 'string' || !KNOWN_EFFORTS.has(effort.trim().toLowerCase())) {
    const shown =
      typeof effort === 'string'
        ? `'${effort}'`
        : `of type ${effort === null ? 'null' : typeof effort}`;
    return [
      {
        domain: ADVISOR_SECTION,
        severity: 'warning',
        message: `[advisor] effort ${shown} is not a recognized thinking level (off, on, low, medium, high, xhigh, max).`,
      },
    ];
  }
  return [];
}

registerConfigSection(ADVISOR_SECTION, AdvisorConfigSchema, {
  toToml: advisorToToml,
  collectDiagnostics: collectAdvisorDiagnostics,
});
