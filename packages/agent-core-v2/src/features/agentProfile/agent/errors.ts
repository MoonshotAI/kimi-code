import { registerErrorDomain, type ErrorDomain } from '#/_base/errors/codes';
import { Error2, isError2 } from '#/_base/errors/errors';
import { ConfigErrors } from '#/app/config/errors';

export const ProfileErrors = {
  codes: {
    MODEL_NOT_CONFIGURED: 'model.not_configured',
    MODEL_CONFIG_INVALID: 'model.config_invalid',
    THINKING_ALIAS_CONFLICT: 'profile.thinking_alias_conflict',
    PROFILE_UNKNOWN: 'profile.unknown',
    PROFILE_ALREADY_BOUND: 'profile.already_bound',
    PROFILE_NOT_BOUND: 'profile.not_bound',
  },
} as const satisfies ErrorDomain;

registerErrorDomain(ProfileErrors);

export function isMissingConfiguredModelError(error: unknown, model: string): boolean {
  if (!isError2(error) || error.details?.['model'] !== model) return false;
  if (error.code !== ConfigErrors.codes.CONFIG_INVALID && error.code !== ProfileErrors.codes.MODEL_CONFIG_INVALID) {
    return false;
  }
  const provider = error.details['provider'];
  return (
    error.message === `Model "${model}" is not configured in config.toml.` ||
    (typeof provider === 'string' &&
      error.message === `Provider "${provider}" referenced by model "${model}" is not configured.`)
  );
}

export type ProfileErrorCode = (typeof ProfileErrors.codes)[keyof typeof ProfileErrors.codes];

export class ProfileError extends Error2 {
  constructor(code: ProfileErrorCode, message: string, details?: Record<string, unknown>) {
    super(code, message, { details });
    this.name = 'ProfileError';
  }
}
