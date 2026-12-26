import { existsSync, readFileSync } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';

import { withoutByteOrderMark } from '@moonshot-ai/agent-core-v2/_base/text/encoding';
import { loopControlToToml } from '@moonshot-ai/agent-core-v2/agent/loop/loopControlConfig';
import {
  permissionFromToml,
  permissionToToml,
} from '@moonshot-ai/agent-core-v2/agent/permissionRules/permissionConfig';
import {
  experimentalFromToml,
  experimentalToToml as coreExperimentalToToml,
} from '@moonshot-ai/agent-core-v2/app/flag/experimentalConfig';
import { cloneRecord, cloneTomlData } from '@moonshot-ai/agent-core-v2/app/config/toml';
import {
  type DomainUpdate,
  planConfigWriteback,
} from '@moonshot-ai/agent-core-v2/app/config/tomlWriteback';
import {
  secondaryModelFromToml,
  secondaryModelToToml,
} from '@moonshot-ai/agent-core-v2/features/subagent/session/secondaryModelSchema';
import { hooksFromToml, hooksToToml } from '@moonshot-ai/agent-core-v2/features/externalHooks/hookConfig';
import { parse as parseToml, stringify as stringifyToml, TomlError } from 'smol-toml';

import { ErrorCodes, KimiError } from '#/errors';
import { atomicWrite } from '#/utils/fs';

import { applyEnvModelConfig, stripEnvModelConfig } from './env-model';
import {
  KimiConfigSchema,
  formatConfigValidationError,
  getDefaultConfig,
  type AutoReviewConfig,
  type BackgroundConfig,
  type ExperimentalConfig,
  type HookDefConfig,
  type ImageConfig,
  type KimiConfig,
  type McpConfig,
  type ModelAlias,
  type MoonshotServiceConfig,
  type OAuthRef,
  type ProviderConfig,
  type ProviderRegistryConfig,
  type ServicesConfig,
  type SubagentConfig,
  type ThinkingConfig,
  validateConfig,
  type WatchConfig,
} from './schema';

function snakeToCamel(str: string): string {
  return str.replaceAll(/_([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

function camelToSnake(str: string): string {
  return str.replaceAll(/[A-Z]/g, (ch: string) => `_${ch.toLowerCase()}`);
}

const DEFAULT_CONFIG_FILE_TEXT = `# ~/.kimi-code/config.toml
# Environment settings for Kimi Code.
# This file starts empty so built-in defaults can apply.
# Login will populate managed Kimi provider and model entries.
`;

export async function ensureConfigFile(filePath: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(filePath, 'wx', 0o600);
    await handle.writeFile(DEFAULT_CONFIG_FILE_TEXT, 'utf-8');
  } catch (error) {
    if (isFileExistsError(error)) return;
    throw error;
  } finally {
    await handle?.close();
  }
}

export function readConfigFile(filePath: string): KimiConfig {
  if (!existsSync(filePath)) {
    return getDefaultConfig();
  }
  const text = readFileSync(filePath, 'utf-8');
  return parseConfigString(text, filePath);
}

export function readConfigFileForUpdate(filePath: string): KimiConfig {
  try {
    return readConfigFile(filePath);
  } catch (error) {
    if (error instanceof KimiError && error.code === ErrorCodes.CONFIG_INVALID) {
      throw invalidConfigForUpdateError(filePath, error);
    }
    throw error;
  }
}

export function invalidConfigForUpdateError(filePath: string, cause: unknown): KimiError {
  return new KimiError(
    ErrorCodes.CONFIG_INVALID,
    `Cannot change settings while ${filePath} is invalid — fix it first (run \`kimi doctor\` for details).`,
    { cause },
  );
}

export function loadRuntimeConfig(
  filePath: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): KimiConfig {
  return applyEnvModelConfig(readConfigFile(filePath), env);
}

export interface RuntimeConfigLoadResult {
  readonly config: KimiConfig;
  readonly fileWarnings: readonly string[];
  readonly envWarnings: readonly string[];
  readonly fileError?: KimiError;
}

export interface ConfigDiagnostics {
  readonly warnings: readonly string[];
}

export function loadRuntimeConfigSafe(
  filePath: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): RuntimeConfigLoadResult {
  const fileWarnings: string[] = [];
  let fileError: KimiError | undefined;
  let config = getDefaultConfig();

  let text: string | undefined;
  try {
    text = existsSync(filePath) ? readFileSync(filePath, 'utf-8') : undefined;
  } catch (error) {
    fileError = new KimiError(
      ErrorCodes.CONFIG_INVALID,
      `Failed to read ${filePath}: ${describeUnknownError(error)}`,
      { cause: error },
    );
    fileWarnings.push(`Failed to read ${filePath}: ${describeUnknownError(error)}.`);
  }

  if (text !== undefined && text.trim().length > 0) {
    let data: Record<string, unknown> | undefined;
    try {
      data = parseToml(withoutByteOrderMark(text)) as Record<string, unknown>;
    } catch (error) {
      fileError = new KimiError(
        ErrorCodes.CONFIG_INVALID,
        `Invalid TOML in ${filePath}: ${describeUnknownError(error)}`,
        { cause: error },
      );
      fileWarnings.push(`Invalid TOML in ${filePath}: ${describeTomlSyntaxError(error)}.`);
    }
    if (data !== undefined) {
      const raw = cloneRecord(data);
      const transformed = transformTomlData(data);
      transformed['raw'] = raw;
      const salvaged = salvageConfigData(transformed);
      if (salvaged.config === undefined) {
        fileError = new KimiError(
          ErrorCodes.CONFIG_INVALID,
          `Invalid configuration in ${filePath}: ${formatConfigValidationError(salvaged.error)}`,
          { cause: salvaged.error },
        );
        fileWarnings.push(
          `Invalid configuration in ${filePath}: ${formatConfigValidationError(salvaged.error)}.`,
        );
      } else {
        config = salvaged.config;
        if (salvaged.dropped.length > 0) {
          fileWarnings.push(
            `Ignored invalid config in ${filePath}: ${salvaged.dropped.join(', ')}. Run \`kimi doctor\` for details.`,
          );
        }
      }
    }
  }

  const envWarnings: string[] = [];
  try {
    config = applyEnvModelConfig(config, env);
  } catch (error) {
    envWarnings.push(
      `Ignoring KIMI_MODEL_* environment overrides: ${describeUnknownError(error)}`,
    );
  }

  return { config, fileWarnings, envWarnings, fileError };
}

const ENTRY_KEYED_SECTIONS = new Set(['providers', 'models']);

interface SalvageResult {
  readonly config: KimiConfig | undefined;
  readonly dropped: readonly string[];
  readonly error?: unknown;
}

function salvageConfigData(transformed: Record<string, unknown>): SalvageResult {
  const dropped: string[] = [];
  for (;;) {
    const result = KimiConfigSchema.safeParse(transformed);
    if (result.success) {
      return { config: result.data, dropped };
    }
    let deletedAny = false;
    for (const issue of result.error.issues) {
      const [section, entry] = issue.path;
      if (typeof section !== 'string' || !(section in transformed)) continue;
      const sectionValue = transformed[section];
      if (
        ENTRY_KEYED_SECTIONS.has(section) &&
        typeof entry === 'string' &&
        isPlainObject(sectionValue)
      ) {
        if (entry in sectionValue) {
          delete sectionValue[entry];
          dropped.push(`${camelToSnake(section)}.${entry}`);
          deletedAny = true;
        }
        continue;
      }
      delete transformed[section];
      dropped.push(camelToSnake(section));
      deletedAny = true;
    }
    if (!deletedAny) {
      return { config: undefined, dropped, error: result.error };
    }
  }
}

function describeUnknownError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describeTomlSyntaxError(error: unknown): string {
  const firstLine = describeUnknownError(error).split('\n', 1)[0] ?? '';
  if (error instanceof TomlError) {
    return `${firstLine} (line ${error.line}, column ${error.column})`;
  }
  return firstLine;
}

export function parseConfigString(tomlText: string, filePath = 'config.toml'): KimiConfig {
  if (tomlText.trim().length === 0) {
    return getDefaultConfig();
  }

  let data: Record<string, unknown>;
  try {
    data = parseToml(withoutByteOrderMark(tomlText)) as Record<string, unknown>;
  } catch (error) {
    throw new KimiError(ErrorCodes.CONFIG_INVALID, `Invalid TOML in ${filePath}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }

  return parseConfigData(data, filePath);
}

function parseConfigData(data: Record<string, unknown>, filePath: string): KimiConfig {
  const raw = cloneRecord(data);
  const transformed = transformTomlData(data);
  transformed['raw'] = raw;

  try {
    return KimiConfigSchema.parse(transformed);
  } catch (error) {
    throw new KimiError(ErrorCodes.CONFIG_INVALID, `Invalid configuration in ${filePath}: ${formatConfigValidationError(error)}`, {
      cause: error,
    });
  }
}

export function transformTomlData(data: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    const targetKey = snakeToCamel(key);

    if (targetKey === 'providers' && isPlainObject(value)) {
      result[targetKey] = transformRecord(value, transformCredentialEntryData);
    } else if (targetKey === 'providerRegistries' && isPlainObject(value)) {
      result[targetKey] = transformRecord(value, transformPlainObject);
    } else if (targetKey === 'models' && isPlainObject(value)) {
      result[targetKey] = transformRecord(value, transformModelData);
    } else if (targetKey === 'thinking' && isPlainObject(value)) {
      result[targetKey] = transformPlainObject(value);
    } else if (targetKey === 'watch' && isPlainObject(value)) {
      result[targetKey] = transformPlainObject(value);
    } else if (targetKey === 'permission' && isPlainObject(value)) {
      result[targetKey] = permissionFromToml(value);
    } else if (targetKey === 'services' && isPlainObject(value)) {
      result[targetKey] = transformRecord(value, transformCredentialEntryData, snakeToCamel);
    } else if (targetKey === 'loopControl' && isPlainObject(value)) {
      result[targetKey] = transformPlainObject(value);
    } else if (targetKey === 'background' && isPlainObject(value)) {
      result[targetKey] = transformPlainObject(value);
    } else if (targetKey === 'image' && isPlainObject(value)) {
      result[targetKey] = transformPlainObject(value);
    } else if (targetKey === 'experimental' && isPlainObject(value)) {
      result[targetKey] = experimentalFromToml(value);
    } else if (targetKey === 'environments' && isPlainObject(value)) {
      result[targetKey] = transformRecord(value, transformPlainObject);
    } else if (targetKey === 'subagent' && isPlainObject(value)) {
      result[targetKey] = transformPlainObject(value);
    } else if (targetKey === 'secondaryModel' && isPlainObject(value)) {
      result[targetKey] = secondaryModelFromToml(value);
    } else if (targetKey === 'autoReview' && isPlainObject(value)) {
      result[targetKey] = transformPlainObject(value);
    } else if (targetKey === 'mcp' && isPlainObject(value)) {
      result[targetKey] = transformPlainObject(value);
    } else if (targetKey === 'hooks' && Array.isArray(value)) {
      result[targetKey] = hooksFromToml(value);
    } else if (!isPlainObject(value)) {
      result[targetKey] = value;
    }
  }
  return result;
}

function transformRecord(
  value: Record<string, unknown>,
  transformEntry: (entry: Record<string, unknown>) => Record<string, unknown>,
  transformName: (name: string) => string = (name) => name,
): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  for (const [entryName, entryConfig] of Object.entries(value)) {
    record[transformName(entryName)] = isPlainObject(entryConfig)
      ? transformEntry(entryConfig)
      : entryConfig;
  }
  return record;
}

function transformPlainObject(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    out[snakeToCamel(key)] = value;
  }
  return out;
}

function transformCredentialEntryData(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    const targetKey = snakeToCamel(key);
    if (targetKey === 'oauth' && isPlainObject(value)) {
      out[targetKey] = transformPlainObject(value);
    } else if (targetKey === 'env' || targetKey === 'customHeaders') {
      out[targetKey] = cloneTomlData(value);
    } else {
      out[targetKey] = value;
    }
  }
  return out;
}

function transformModelData(data: Record<string, unknown>): Record<string, unknown> {
  const out = transformPlainObject(data);
  if (isPlainObject(out['overrides'])) {
    out['overrides'] = transformPlainObject(out['overrides']);
  }
  if (isPlainObject(out['upgrade'])) {
    out['upgrade'] = transformPlainObject(out['upgrade']);
  }
  return out;
}

export async function writeConfigFile(filePath: string, config: KimiConfig): Promise<void> {
  const validated = validateConfig(stripEnvModelConfig(config));
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  const nextData = configToTomlData(validated);
  if (!existsSync(filePath)) {
    await atomicWrite(filePath, `${stringifyToml(nextData)}\n`);
    return;
  }
  const originalText = withoutByteOrderMark(readFileSync(filePath, 'utf-8'));
  if (originalText.trim().length === 0) {
    const rendered = stringifyToml(nextData);
    await atomicWrite(filePath, rendered.length > 0 ? `${rendered}\n` : rendered);
    return;
  }
  let previousData: Record<string, unknown>;
  try {
    previousData = parseToml(originalText) as Record<string, unknown>;
  } catch (error) {
    throw new KimiError(ErrorCodes.CONFIG_INVALID, `Invalid TOML in ${filePath}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  const keys = [...new Set([...Object.keys(previousData), ...Object.keys(nextData)])];
  const updates: DomainUpdate[] = keys.map((snakeKey) => ({
    snakeKey,
    previousValue: previousData[snakeKey],
    nextValue: nextData[snakeKey],
  }));
  const planned = planConfigWriteback(originalText, updates, nextData);
  if (planned === originalText) return;
  await atomicWrite(filePath, planned ?? `${stringifyToml(nextData)}\n`);
}

export function configToTomlData(config: KimiConfig): Record<string, unknown> {
  const out = cloneRecord(config.raw);

  delete out['default_yolo'];
  delete out['defaultYolo'];
  delete out['defaultPermissionMode'];
  delete out['default_thinking'];
  delete out['defaultThinking'];

  const scalarFields: (keyof KimiConfig)[] = [
    'defaultProvider',
    'defaultModel',
    'planMode',
    'yolo',
    'defaultPermissionMode',
    'defaultPlanMode',
    'autoSessionTitle',
    'mergeAllAvailableSkills',
    'extraSkillDirs',
    'extraAgentDirs',
    'telemetry',
    'disableFeedbackSurvey',
  ];
  for (const key of scalarFields) {
    setDefined(out, camelToSnake(key), config[key]);
  }

  setRecordSection(out, 'providers', config.providers, providerToToml);
  setRecordSection(out, 'provider_registries', config.providerRegistries, providerRegistryToToml);
  setRecordSection(out, 'models', config.models, modelToToml);
  setSection(out, 'thinking', config.thinking, thinkingToToml);
  setSection(out, 'services', config.services, servicesToToml);
  setSection(
    out,
    'loop_control',
    config.loopControl,
    (loopControl, rawLoopControl) =>
      loopControlToToml(loopControl, rawLoopControl) as Record<string, unknown>,
  );
  setSection(out, 'background', config.background, backgroundToToml);
  setSection(out, 'subagent', config.subagent, subagentToToml);
  setSection(out, 'secondary_model', config.secondaryModel, (value, raw) =>
    secondaryModelToToml(value, raw) as Record<string, unknown>,
  );
  setSection(out, 'auto_review', config.autoReview, autoReviewToToml);
  setSection(out, 'mcp', config.mcp, mcpToToml);
  setSection(out, 'image', config.image, imageToToml);
  setSection(out, 'watch', config.watch, watchToToml);
  setSection(out, 'experimental', config.experimental, experimentalToToml);
  setSection(
    out,
    'permission',
    config.permission,
    (permission, rawPermission) =>
      permissionToToml(permission, rawPermission) as Record<string, unknown>,
  );
  setHooks(out, config.hooks);

  return out;
}

function setRecordSection<T>(
  out: Record<string, unknown>,
  snakeKey: string,
  value: Record<string, T> | undefined,
  toToml: (v: T, raw: unknown) => Record<string, unknown>,
): void {
  if (value === undefined) {
    delete out[snakeKey];
    return;
  }

  const rawSub = cloneRecord(out[snakeKey]);
  const converted: Record<string, unknown> = {};
  for (const [entryName, entryConfig] of Object.entries(value)) {
    converted[entryName] = toToml(entryConfig, rawSub[entryName]);
  }

  if (Object.keys(converted).length > 0) {
    out[snakeKey] = converted;
  } else {
    delete out[snakeKey];
  }
}

function setSection<T>(
  out: Record<string, unknown>,
  snakeKey: string,
  value: T | undefined,
  toToml: (v: T, raw: unknown) => Record<string, unknown>,
): void {
  if (value === undefined) {
    delete out[snakeKey];
    return;
  }
  const rawSub = cloneRecord(out[snakeKey]);
  const converted = toToml(value, rawSub);
  if (Object.keys(converted).length > 0) {
    out[snakeKey] = converted;
  } else {
    delete out[snakeKey];
  }
}

function providerToToml(provider: ProviderConfig, rawProvider: unknown): Record<string, unknown> {
  const out = cloneRecord(rawProvider);
  for (const key of PROVIDER_CREDENTIAL_FIELDS) {
    if (provider[key] === undefined) delete out[camelToSnake(key)];
  }
  for (const [key, value] of Object.entries(provider)) {
    if (key === 'oauth' && value !== undefined) {
      out[camelToSnake(key)] = oauthToToml(value as OAuthRef);
    } else if ((key === 'env' || key === 'customHeaders') && value !== undefined) {
      out[camelToSnake(key)] = cloneTomlData(value);
    } else {
      setDefined(out, camelToSnake(key), value);
    }
  }
  return out;
}

const PROVIDER_CREDENTIAL_FIELDS = [
  'apiKey',
  'oauth',
  'apiKeyEnv',
  'searchUrl',
  'feedbackUrl',
  'registry',
] as const;

function providerRegistryToToml(
  registry: ProviderRegistryConfig,
  rawRegistry: unknown,
): Record<string, unknown> {
  const out = cloneRecord(rawRegistry);
  for (const key of PROVIDER_REGISTRY_OPTIONAL_FIELDS) {
    if (registry[key] === undefined) delete out[camelToSnake(key)];
  }
  for (const [key, value] of Object.entries(registry)) {
    setDefined(out, camelToSnake(key), value);
  }
  return out;
}

const PROVIDER_REGISTRY_OPTIONAL_FIELDS = ['apiKey', 'apiKeyEnv', 'exclude'] as const;

function modelToToml(model: ModelAlias, rawModel: unknown): Record<string, unknown> {
  const out = cloneRecord(rawModel);
  if (!Object.hasOwn(model, 'upgrade')) delete out['upgrade'];
  for (const [key, value] of Object.entries(model)) {
    if (key === 'capabilities' && Array.isArray(value)) {
      out[camelToSnake(key)] = [...value];
    } else if (key === 'overrides' && isPlainObject(value)) {
      const rawOverrides = isPlainObject(rawModel) ? rawModel['overrides'] : undefined;
      out['overrides'] = modelOverridesToToml(value, rawOverrides);
    } else if (key === 'upgrade') {
      out['upgrade'] = isPlainObject(value) ? modelOverridesToToml(value, undefined) : undefined;
    } else {
      setDefined(out, camelToSnake(key), value);
    }
  }
  return out;
}

function modelOverridesToToml(
  overrides: Record<string, unknown>,
  rawOverrides: unknown,
): Record<string, unknown> {
  const out = cloneRecord(rawOverrides);
  for (const [key, value] of Object.entries(overrides)) {
    if (key === 'capabilities' && Array.isArray(value)) {
      out[camelToSnake(key)] = [...value];
    } else {
      setDefined(out, camelToSnake(key), value);
    }
  }
  return out;
}

function thinkingToToml(thinking: ThinkingConfig, rawThinking: unknown): Record<string, unknown> {
  const out = cloneRecord(rawThinking);
  delete out['mode'];
  for (const [key, value] of Object.entries(thinking)) {
    setDefined(out, camelToSnake(key), value);
  }
  return out;
}

function servicesToToml(services: ServicesConfig, rawServices: unknown): Record<string, unknown> {
  const out = cloneRecord(rawServices);
  if (services.moonshotSearch !== undefined) {
    out['moonshot_search'] = serviceToToml(services.moonshotSearch);
  } else {
    delete out['moonshot_search'];
  }
  if (services.moonshotFetch !== undefined) {
    out['moonshot_fetch'] = serviceToToml(services.moonshotFetch);
  } else {
    delete out['moonshot_fetch'];
  }
  return out;
}

function serviceToToml(service: MoonshotServiceConfig): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(service)) {
    if (key === 'oauth' && value !== undefined) {
      out[camelToSnake(key)] = oauthToToml(value as OAuthRef);
    } else if (key === 'customHeaders' && value !== undefined) {
      out[camelToSnake(key)] = cloneTomlData(value);
    } else {
      setDefined(out, camelToSnake(key), value);
    }
  }
  return out;
}

function backgroundToToml(
  background: BackgroundConfig,
  rawBackground: unknown,
): Record<string, unknown> {
  const out = cloneRecord(rawBackground);
  for (const [key, value] of Object.entries(background)) {
    setDefined(out, camelToSnake(key), value);
  }
  return out;
}

function subagentToToml(subagent: SubagentConfig, rawSubagent: unknown): Record<string, unknown> {
  const out = cloneRecord(rawSubagent);
  for (const [key, value] of Object.entries(subagent)) {
    setDefined(out, camelToSnake(key), value);
  }
  return out;
}

function autoReviewToToml(
  autoReview: AutoReviewConfig,
  rawAutoReview: unknown,
): Record<string, unknown> {
  const out = cloneRecord(rawAutoReview);
  for (const [key, value] of Object.entries(autoReview)) {
    setDefined(out, camelToSnake(key), value);
  }
  return out;
}
function mcpToToml(mcp: McpConfig, rawMcp: unknown): Record<string, unknown> {
  const out = cloneRecord(rawMcp);
  for (const [key, value] of Object.entries(mcp)) {
    setDefined(out, camelToSnake(key), value);
  }
  return out;
}

function imageToToml(image: ImageConfig, rawImage: unknown): Record<string, unknown> {
  const out = cloneRecord(rawImage);
  for (const [key, value] of Object.entries(image)) {
    setDefined(out, camelToSnake(key), value);
  }
  return out;
}

function watchToToml(watch: WatchConfig, rawWatch: unknown): Record<string, unknown> {
  const out = cloneRecord(rawWatch);
  for (const [key, value] of Object.entries(watch)) {
    setDefined(out, camelToSnake(key), value);
  }
  return out;
}

function experimentalToToml(
  experimental: ExperimentalConfig,
  rawExperimental: unknown,
): Record<string, unknown> {
  return coreExperimentalToToml(experimental, rawExperimental) as Record<string, unknown>;
}

function setHooks(out: Record<string, unknown>, hooks: readonly HookDefConfig[] | undefined): void {
  if (hooks === undefined) {
    delete out['hooks'];
    return;
  }
  out['hooks'] = hooksToToml(hooks, out['hooks']);
}

function oauthToToml(oauth: OAuthRef): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(oauth)) {
    setDefined(out, camelToSnake(key), value);
  }
  return out;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function setDefined(target: Record<string, unknown>, key: string, value: unknown): void {
  if (value !== undefined) {
    target[key] = value;
  } else {
    delete target[key];
  }
}

function isFileExistsError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'EEXIST'
  );
}
