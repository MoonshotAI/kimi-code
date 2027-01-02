
import { v4 as randomUUID } from 'uuid';
import type { AddProviderInput, AddProviderModelInput, AppCatalogModel, AppCatalogProvider, AppProvider, ProviderModelProtocol, UpdateProviderInput } from '../api/types';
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
  offEffort?: string;
  adaptiveThinking?: boolean;
  protocol?: ProviderModelProtocol;
  maxOutputSize?: number;
}

const MODEL_PROTOCOLS: readonly ProviderModelProtocol[] = ['anthropic', 'openai', 'openai_responses'];

export interface ProviderFormState {
  id: string;
  displayName?: string;
  type: string;
  apiKey: string;
  baseUrl: string;
  models: ModelRow[];
}

export function emptyModelRow(): ModelRow {
  return {
    model: '',
    maxContextSize: '',
    displayName: '',
    capabilities: ['tool_use', 'thinking'],
    supportEfforts: [],
    adaptiveThinking: true,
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
      ...(typeof record['maxOutputSize'] === 'number' ? { maxOutputSize: record['maxOutputSize'] } : {}),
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
  | 'baseUrlRequired'
  | 'modelRequired'
  | 'contextSizeRequired'
  | 'contextSizeInvalid';

export const PROVIDER_ID_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}\-_ ]*$/u;

const FALLBACK_PROVIDER_ID = 'provider';

function randomIdSuffix(): string {
  return randomUUID().replaceAll('-', '').slice(0, 8);
}

export function uniqueProviderId(base: string, takenIds: ReadonlySet<string>): string {
  if (!takenIds.has(base)) return base;
  let candidate = `${base}-${randomIdSuffix()}`;
  while (takenIds.has(candidate)) candidate = `${base}-${randomIdSuffix()}`;
  return candidate;
}

export function providerIdFromName(name: string, takenIds: ReadonlySet<string>): string {
  if (name.trim() === '') return '';
  const cleaned = name
    .replace(/[^\p{L}\p{N}\-_ ]+/gu, ' ')
    .replace(/^[-_ ]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const base = PROVIDER_ID_PATTERN.test(cleaned) ? cleaned : FALLBACK_PROVIDER_ID;
  return uniqueProviderId(base, takenIds);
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
    supportEfforts: [...(model.supportEfforts ?? [])],
    adaptiveThinking: true,
    ...(model.maxOutputSize !== undefined ? { maxOutputSize: model.maxOutputSize } : {}),
    ...(model.offEffort !== undefined ? { offEffort: model.offEffort } : {}),
  };
}

export const MANAGED_MODEL_CAPABILITIES = ['image_in', 'video_in', 'dynamically_loaded_tools'] as const;
export type ManagedModelCapability = (typeof MANAGED_MODEL_CAPABILITIES)[number];

export function setManagedCapabilities(
  capabilities: readonly string[],
  enabled: ReadonlySet<string>,
): string[] {
  const managed = new Set<string>(MANAGED_MODEL_CAPABILITIES);
  const next = capabilities.filter((cap) => !managed.has(cap) || enabled.has(cap));
  for (const cap of MANAGED_MODEL_CAPABILITIES) {
    if (enabled.has(cap) && !next.includes(cap)) next.push(cap);
  }
  return next;
}

const THINKING_CAPABILITIES = ['thinking', 'always_thinking'] as const;

function setThinkingCapability(capabilities: readonly string[], declared: ReadonlySet<string>): string[] {
  const thinking = THINKING_CAPABILITIES.find((cap) => declared.has(cap));
  if (thinking === undefined) return [...capabilities];
  const others = new Set<string>(THINKING_CAPABILITIES.filter((cap) => cap !== thinking));
  if (capabilities.includes(thinking) && !capabilities.some((cap) => others.has(cap))) {
    return [...capabilities];
  }
  return [...capabilities.filter((cap) => !others.has(cap) && cap !== thinking), thinking];
}

export function normalizeEfforts(values: readonly string[]): string[] {
  const efforts: string[] = [];
  for (const value of values) {
    for (const part of value.split(/[,，]/)) {
      const effort = part.trim().toLowerCase();
      if (effort !== '' && !efforts.includes(effort)) efforts.push(effort);
    }
  }
  return efforts;
}

export function flattenCatalogModels(
  providers: readonly AppCatalogProvider[],
  preferredProviderId?: string,
): AppCatalogModel[] {
  const preferred = providers.filter((provider) => provider.id === preferredProviderId);
  const rest = providers.filter((provider) => provider.id !== preferredProviderId);
  return [...preferred, ...rest].flatMap((provider) => provider.models);
}

function modelIdTail(id: string): string {
  return id.slice(id.lastIndexOf('/') + 1);
}

export function findCatalogModel(
  models: readonly AppCatalogModel[],
  id: string,
): AppCatalogModel | undefined {
  const key = id.trim().toLowerCase();
  if (key === '') return undefined;
  const exact = models.find((model) => model.id.toLowerCase() === key);
  if (exact !== undefined) return exact;
  const tail = modelIdTail(key);
  return models.find((model) => modelIdTail(model.id.toLowerCase()) === tail);
}

export function applyCatalogDefaults(
  row: ModelRow,
  model: AppCatalogModel,
  opts: { capabilities: boolean },
): ModelRow {
  const next: ModelRow = { ...row };
  if (row.maxContextSize.trim() === '' && model.maxContextSize > 0) {
    next.maxContextSize = String(model.maxContextSize);
  }
  if (row.maxOutputSize === undefined && model.maxOutputSize !== undefined) {
    next.maxOutputSize = model.maxOutputSize;
  }
  if (row.supportEfforts.length === 0 && model.supportEfforts !== undefined) {
    next.supportEfforts = [...model.supportEfforts];
  }
  if (row.offEffort === undefined && model.offEffort !== undefined) {
    next.offEffort = model.offEffort;
  }
  if (opts.capabilities) {
    const declared = new Set(model.capabilities ?? []);
    next.capabilities = setThinkingCapability(setManagedCapabilities(row.capabilities, declared), declared);
  }
  return next;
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
  if (opts.requireBaseUrl === true && state.baseUrl.trim() === '') return 'baseUrlRequired';
  if (state.models.length === 0) return 'modelRequired';
  for (const row of state.models) {
    if (row.model.trim() === '') return 'modelRequired';
    const size = row.maxContextSize.trim();
    if (size === '') return 'contextSizeRequired';
    if (!/^\d+$/.test(size) || Number(size) < 1) return 'contextSizeInvalid';
  }
  return null;
}

function capabilitiesForRow(row: ModelRow): string[] {
  const capabilities = [...row.capabilities];
  if (
    row.supportEfforts.length > 0 &&
    !capabilities.includes('thinking') &&
    !capabilities.includes('always_thinking')
  ) {
    capabilities.push('thinking');
  }
  return capabilities;
}

function buildModels(rows: ModelRow[]): AddProviderModelInput[] {
  return rows.map((row) => {
    const displayName = row.displayName.trim();
    const capabilities = capabilitiesForRow(row);
    return {
      model: row.model.trim(),
      maxContextSize: Number(row.maxContextSize.trim()),
      ...(capabilities.length > 0 ? { capabilities } : {}),
      ...(row.supportEfforts.length > 0 ? { supportEfforts: [...row.supportEfforts] } : {}),
      ...(row.offEffort !== undefined ? { offEffort: row.offEffort } : {}),
      ...(row.adaptiveThinking !== undefined ? { adaptiveThinking: row.adaptiveThinking } : {}),
      ...(row.protocol !== undefined ? { protocol: row.protocol } : {}),
      ...(row.maxOutputSize !== undefined ? { maxOutputSize: row.maxOutputSize } : {}),
      ...(displayName === '' ? {} : { displayName }),
    };
  });
}

export function buildAddProviderInput(state: ProviderFormState): AddProviderInput {
  const id = state.id.trim();
  const displayName = (state.displayName ?? '').trim();
  const apiKey = state.apiKey.trim();
  const baseUrl = state.baseUrl.trim();
  return {
    id,
    ...(displayName === '' || displayName === id ? {} : { displayName }),
    type: state.type,
    models: buildModels(state.models),
    ...(apiKey === '' ? {} : { apiKey }),
    ...(baseUrl === '' ? {} : { baseUrl }),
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
  const baseUrl = state.baseUrl.trim();
  const configuredDefault = opts?.existingDefaultModel?.trim() ?? '';
  const bareDefault =
    configuredDefault.indexOf('/') >= 0
      ? configuredDefault.slice(configuredDefault.indexOf('/') + 1)
      : configuredDefault;
  return {
    ...(existing !== undefined && displayName !== ''
      ? { displayName: displayName === existing.id ? '' : displayName }
      : {}),
    type: state.type,
    models,
    ...(apiKey === '' && opts?.includeBlankApiKey !== true ? {} : { apiKey }),
    ...(baseUrl === '' ? {} : { baseUrl }),
    ...(bareDefault !== '' && models.some((m) => m.model === bareDefault)
      ? { defaultModel: bareDefault }
      : {}),
  };
}

export function isManagedOAuthProvider(provider: { id: string; type: string }): boolean {
  return provider.id === MANAGED_KIMI_CODE_PROVIDER_ID && provider.type === 'kimi';
}
