import { z } from 'zod';

import { type IConfigService } from '#/app/config/config';
import { registerConfigSection } from '#/app/config/configSectionContributions';

export const SPEC_RUN_SECTION = 'spec.run';

export const DEFAULT_SPEC_RUN_CONFIG = {
  maxTurns: 0,
  maxVerificationRounds: 12,
  verifierTimeoutMs: 30 * 60 * 1000,
  maxConsecutiveVerifierErrors: 3,
} as const;

export const SpecRunConfigSchema = z.object({
  maxTurns: z.number().int().min(0).optional(),
  maxVerificationRounds: z.number().int().min(0).optional(),
  verifierTimeoutMs: z.number().int().min(1).optional(),
  maxConsecutiveVerifierErrors: z.number().int().min(0).optional(),
});

export type SpecRunConfig = z.infer<typeof SpecRunConfigSchema>;

registerConfigSection(SPEC_RUN_SECTION, SpecRunConfigSchema, {
  defaultValue: DEFAULT_SPEC_RUN_CONFIG,
});

export function resolveSpecRunConfig(config: IConfigService): {
  readonly maxTurns: number;
  readonly maxVerificationRounds: number;
  readonly verifierTimeoutMs: number;
  readonly maxConsecutiveVerifierErrors: number;
} {
  const value = config.get<SpecRunConfig | undefined>(SPEC_RUN_SECTION);
  return {
    maxTurns: value?.maxTurns ?? DEFAULT_SPEC_RUN_CONFIG.maxTurns,
    maxVerificationRounds:
      value?.maxVerificationRounds ?? DEFAULT_SPEC_RUN_CONFIG.maxVerificationRounds,
    verifierTimeoutMs: value?.verifierTimeoutMs ?? DEFAULT_SPEC_RUN_CONFIG.verifierTimeoutMs,
    maxConsecutiveVerifierErrors:
      value?.maxConsecutiveVerifierErrors ?? DEFAULT_SPEC_RUN_CONFIG.maxConsecutiveVerifierErrors,
  };
}