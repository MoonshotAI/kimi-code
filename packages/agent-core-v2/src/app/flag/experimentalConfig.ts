import { z } from 'zod';

import { cloneRecord, isPlainObject, setDefined } from '#/app/config/toml';

import { EXPERIMENTAL_PROFILES, type ExperimentalProfile } from './flagRegistry';

export const BETA_MASTER_CONFIG_KEY = 'beta';
export const MASTER_ENV = 'KIMI_CODE_EXPERIMENTAL_FLAG';
export const LEGACY_CLI_ONLY_EXPERIMENTAL_KEYS: ReadonlySet<string> = new Set([
  'notify_user',
]);

export const ExperimentalBucketSchema = z.record(z.string(), z.boolean());

export type ExperimentalBucketConfig = z.infer<typeof ExperimentalBucketSchema>;

export const ExperimentalConfigSchema = z
  .object({
    cli: ExperimentalBucketSchema.optional(),
    desktop: ExperimentalBucketSchema.optional(),
  })
  .strict();

export type ExperimentalConfig = z.infer<typeof ExperimentalConfigSchema>;

const EXPERIMENTAL_PROFILE_SET: ReadonlySet<string> = new Set(EXPERIMENTAL_PROFILES);

export const experimentalFromToml = (rawSnake: unknown): unknown => {
  if (!isPlainObject(rawSnake)) return rawSnake;

  const out: Record<string, unknown> = {};
  for (const profile of EXPERIMENTAL_PROFILES) {
    const rawBucket = rawSnake[profile];
    if (rawBucket !== undefined) {
      out[profile] = isPlainObject(rawBucket) ? cloneRecord(rawBucket) : rawBucket;
    }
  }

  for (const [key, value] of Object.entries(rawSnake)) {
    if (EXPERIMENTAL_PROFILE_SET.has(key)) continue;
    if (typeof value !== 'boolean') {
      out[key] = value;
      continue;
    }
    const targetProfiles: readonly ExperimentalProfile[] = LEGACY_CLI_ONLY_EXPERIMENTAL_KEYS.has(
      key,
    )
      ? ['cli']
      : EXPERIMENTAL_PROFILES;
    for (const profile of targetProfiles) {
      const existing = out[profile];
      if (existing === undefined) {
        out[profile] = { [key]: value };
      } else if (isPlainObject(existing) && !Object.hasOwn(existing, key)) {
        existing[key] = value;
      }
    }
  }

  return out;
};

export const experimentalToToml = (value: unknown, _rawSnake?: unknown): unknown => {
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (EXPERIMENTAL_PROFILE_SET.has(key) && isPlainObject(entry)) {
      const bucket: Record<string, unknown> = {};
      for (const [flagKey, flagValue] of Object.entries(entry)) {
        setDefined(bucket, flagKey, flagValue);
      }
      if (Object.keys(bucket).length > 0) {
        out[key] = bucket;
      }
      continue;
    }
    setDefined(out, key, entry);
  }
  return out;
};
