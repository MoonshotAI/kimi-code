
import type {
  AddProviderInput,
  AddProviderModelInput,
  AppCatalogModel,
  AppProvider,
  ProviderModelProtocol,
  UpdateProviderInput,
} from '../api/types';
import { MANAGED_KIMI_CODE_PROVIDER_ID } from '../api/types';

export const PROVIDER_TYPES = [
  'kimi',
  'openai',
  'openai_responses',
  'anthropic',
  'google-genai',
  'vertexai',
] as const;

export interface ModelRow {
  model: string;
  maxContextSize: string;
  displayName: string;
  capabilities: string[];
  supportEfforts: string[];
  defaultEffort?: string;
  offEffort?: string;
  adaptiveThinking?: boolean;
  protocol?: ProviderModelProtocol;
  baseUrl: string;
  maxInputSize?: number;
  maxOutputSize?: number;
}

const MODEL_PROTOCOLS: readonly ProviderModelProtocol[] = ['anthropic', 'openai', 'openai_responses'];

export interface ProviderFormState {
  id: string;
  displayName?: string;
  type: string;
  apiKey: string;
  apiKeyEnv?: string;
  customHeaders?: string;
  env?: string;
  baseUrl: string;
  defaultModel?: string;
  models: ModelRow[];
}

export function formatKeyValueLines(value: Record<string, string> | undefined): string {
  if (value === undefined) return '';
  return Object.entries(value)
    .map(([key, entry]) => `${key}=${entry}`)
    .join('\n');
}

export function parseKeyValueLines(text: string | undefined): Record<string, string> | undefined {
  const entries: Array<[string, string]> = [];
  for (const line of (text ?? '').split('\n')) {
    const separator = line.indexOf('=');
    if (separator === -1) continue;
    const key = line.slice(0, separator).trim();
    if (key === '') continue;
    entries.push([key, line.slice(separator + 1).trim()]);
  }
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

export function emptyModelRow(): ModelRow {
  return {
    model: '',
    maxContextSize: '',
    displayName: '',
    capabilities: ['tool_use', 'thinking'],
    supportEfforts: [],
    adaptiveThinking: true,
    baseUrl: '',
  };
}

export function providerModelRows(
  provider: AppProvider,
  configModels: Record<string, unknown> | undefined,
): ModelRow[] {
  const rows: ModelRow[] = [];
  for (const raw of Object.values(configModels ?? {})) {
    if (raw === null || typeof raw !== 'object') continue;
    const record = raw as Record<string, unknown>;
    if (record['provider'] !== provider.id) continue;
    const protocol = MODEL_PROTOCOLS.find((candidate) => candidate === record['protocol']);
    const overrides = record['overrides'];
    const overriddenName =
      overrides !== null && typeof overrides === 'object'
        ? (overrides as Record<string, unknown>)['displayName']
        : undefined;
    const displayName = typeof overriddenName === 'string' ? overriddenName : record['displayName'];
    rows.push({
      model: typeof record['model'] === 'string' ? record['model'] : '',
      maxContextSize:
        typeof record['maxContextSize'] === 'number' ? String(record['maxContextSize']) : '',
      displayName: typeof displayName === 'string' ? displayName : '',
      baseUrl: typeof record['baseUrl'] === 'string' ? record['baseUrl'] : '',
      capabilities: Array.isArray(record['capabilities'])
        ? record['capabilities'].filter((c): c is string => typeof c === 'string')
        : [],
      supportEfforts: Array.isArray(record['supportEfforts'])
        ? record['supportEfforts'].filter((e): e is string => typeof e === 'string')
        : [],
      ...(typeof record['adaptiveThinking'] === 'boolean'
        ? { adaptiveThinking: record['adaptiveThinking'] }
        : {}),
      ...(protocol !== undefined ? { protocol } : {}),
      ...(typeof record['maxInputSize'] === 'number'
        ? { maxInputSize: record['maxInputSize'] }
        : {}),
      ...(typeof record['maxOutputSize'] === 'number'
        ? { maxOutputSize: record['maxOutputSize'] }
        : {}),
      ...(typeof record['defaultEffort'] === 'string'
        ? { defaultEffort: record['defaultEffort'] }
        : {}),
      ...(typeof record['offEffort'] === 'string' ? { offEffort: record['offEffort'] } : {}),
    });
  }
  return rows;
}

export type ProviderFormError =
  | 'nameRequired'
  | 'idRequired'
  | 'idInvalid'
  | 'apiKeyRequired'
  | 'credentialConflict'
  | 'baseUrlRequired'
  | 'modelRequired'
  | 'contextSizeRequired'
  | 'contextSizeInvalid'
  | 'defaultModelUnknown';

export const PROVIDER_ID_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}\-_ ]*$/u;

const FALLBACK_PROVIDER_ID = 'provider';

export function providerIdFromName(name: string, takenIds: ReadonlySet<string>): string {
  if (name.trim() === '') return '';
  const cleaned = name
    .replaceAll(/[^\p{L}\p{N}\-_ ]+/gu, ' ')
    .replace(/^[-_ ]+/, '')
    .replaceAll(/\s+/g, ' ')
    .trim();
  const base = PROVIDER_ID_PATTERN.test(cleaned) ? cleaned : FALLBACK_PROVIDER_ID;
  if (!takenIds.has(base)) return base;
  let suffix = 2;
  while (takenIds.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

export function importedProviderDisplayName(
  name: string,
  id: string,
  opts: { existing: boolean; nameEdited: boolean },
): string | undefined {
  if (opts.existing && !opts.nameEdited) return undefined;
  const trimmed = name.trim();
  if (trimmed !== id) return trimmed;
  return opts.existing ? '' : undefined;
}

export function adaptBaseUrlForType(baseUrl: string, type: string): string {
  return type === 'anthropic' ? baseUrl.replace(/\/v1\/?$/, '') : baseUrl;
}

export function catalogModelToRow(model: AppCatalogModel): ModelRow {
  return {
    model: model.id,
    maxContextSize: model.maxContextSize > 0 ? String(model.maxContextSize) : '',
    displayName: model.name ?? '',
    capabilities: [...(model.capabilities ?? ['tool_use', 'thinking'])],
    supportEfforts: [],
    adaptiveThinking: true,
    baseUrl: '',
  };
}

export function validateProviderForm(
  state: ProviderFormState,
  opts: { requireApiKey?: boolean; requireBaseUrl?: boolean; editing?: boolean } = {},
): ProviderFormError | null {
  if ((state.displayName ?? '').trim() === '') return 'nameRequired';
  if (opts.editing !== true) {
    const id = state.id.trim();
    if (id === '') return 'idRequired';
    if (!PROVIDER_ID_PATTERN.test(id)) return 'idInvalid';
  }
  if (opts.requireApiKey === true && state.apiKey.trim() === '') return 'apiKeyRequired';
  if (state.apiKey.trim() !== '' && (state.apiKeyEnv ?? '').trim() !== '') {
    return 'credentialConflict';
  }
  if (opts.requireBaseUrl === true && state.baseUrl.trim() === '') return 'baseUrlRequired';
  if (state.models.length === 0) return 'modelRequired';
  for (const row of state.models) {
    if (row.model.trim() === '') return 'modelRequired';
    const size = row.maxContextSize.trim();
    if (size === '') return 'contextSizeRequired';
    if (!/^\d+$/.test(size) || Number(size) < 1) return 'contextSizeInvalid';
  }
  const defaultModel = (state.defaultModel ?? '').trim();
  if (defaultModel !== '' && !state.models.some((row) => row.model.trim() === defaultModel)) {
    return 'defaultModelUnknown';
  }
  return null;
}

function buildModels(rows: ModelRow[]): AddProviderModelInput[] {
  return rows.map((row) => {
    const displayName = row.displayName.trim();
    const baseUrl = row.baseUrl.trim();
    return {
      model: row.model.trim(),
      maxContextSize: Number(row.maxContextSize.trim()),
      ...(row.capabilities.length > 0 ? { capabilities: [...row.capabilities] } : {}),
      ...(row.supportEfforts.length > 0 ? { supportEfforts: [...row.supportEfforts] } : {}),
      ...(row.adaptiveThinking !== undefined ? { adaptiveThinking: row.adaptiveThinking } : {}),
      ...(row.protocol !== undefined ? { protocol: row.protocol } : {}),
      baseUrl,
      ...(row.maxInputSize !== undefined ? { maxInputSize: row.maxInputSize } : {}),
      ...(row.maxOutputSize !== undefined ? { maxOutputSize: row.maxOutputSize } : {}),
      ...(row.defaultEffort !== undefined ? { defaultEffort: row.defaultEffort } : {}),
      ...(row.offEffort !== undefined ? { offEffort: row.offEffort } : {}),
      ...(displayName === '' ? {} : { displayName }),
    };
  });
}

export function buildAddProviderInput(state: ProviderFormState): AddProviderInput {
  const id = state.id.trim();
  const displayName = (state.displayName ?? '').trim();
  const apiKey = state.apiKey.trim();
  const apiKeyEnv = (state.apiKeyEnv ?? '').trim();
  const customHeaders = parseKeyValueLines(state.customHeaders);
  const env = parseKeyValueLines(state.env);
  const baseUrl = state.baseUrl.trim();
  const defaultModel = (state.defaultModel ?? '').trim();
  return {
    id,
    ...(displayName === '' || displayName === id ? {} : { displayName }),
    type: state.type,
    models: buildModels(state.models),
    ...(apiKey === '' ? {} : { apiKey }),
    ...(apiKeyEnv === '' ? {} : { apiKeyEnv }),
    ...(customHeaders === undefined ? {} : { customHeaders }),
    ...(env === undefined ? {} : { env }),
    ...(baseUrl === '' ? {} : { baseUrl }),
    ...(defaultModel === '' ? {} : { defaultModel }),
  };
}

export function buildUpdateProviderInput(
  state: ProviderFormState,
  existing?: AppProvider,
  opts?: { includeBlankApiKey?: boolean; existingDefaultModel?: string },
): UpdateProviderInput {
  const models = buildModels(state.models);
  const displayName = (state.displayName ?? '').trim();
  const apiKey = state.apiKey.trim();
  const apiKeyEnv = (state.apiKeyEnv ?? '').trim();
  const customHeaders = parseKeyValueLines(state.customHeaders);
  const env = parseKeyValueLines(state.env);
  const baseUrl = state.baseUrl.trim();
  const configuredDefault = opts?.existingDefaultModel?.trim() ?? '';
  const bareDefault =
    configuredDefault.indexOf('/') >= 0
      ? configuredDefault.slice(configuredDefault.indexOf('/') + 1)
      : configuredDefault;
  const defaultModel = (state.defaultModel ?? '').trim();
  return {
    ...(existing !== undefined && displayName !== ''
      ? { displayName: displayName === existing.id ? '' : displayName }
      : {}),
    type: state.type,
    models,
    ...(apiKey === '' && opts?.includeBlankApiKey !== true ? {} : { apiKey }),
    ...(apiKeyEnv === '' ? {} : { apiKeyEnv }),
    ...(customHeaders !== undefined
      ? { customHeaders }
      : existing !== undefined && Object.keys(existing.customHeaders ?? {}).length > 0
        ? { customHeaders: {} }
        : {}),
    ...(env !== undefined
      ? { env }
      : existing !== undefined && Object.keys(existing.env ?? {}).length > 0
        ? { env: {} }
        : {}),
    ...(baseUrl === '' ? {} : { baseUrl }),
    ...(defaultModel !== ''
      ? { defaultModel }
      : bareDefault !== ''
        ? { defaultModel: null }
        : {}),
  };
}

export function isManagedOAuthProvider(provider: { id: string; type: string }): boolean {
  return provider.id === MANAGED_KIMI_CODE_PROVIDER_ID && provider.type === 'kimi';
}
