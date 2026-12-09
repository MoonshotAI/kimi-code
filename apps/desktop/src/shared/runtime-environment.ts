export const RUNTIME_ENVIRONMENT_KEYS = [
  'KIMI_CODE_HOME',
  'KIMI_CODE_OAUTH_HOST',
  'KIMI_CODE_BASE_URL',
  'KIMI_CODE_REMOTE_CONTROL_RELAY_URL',
  'AGENTRUNS_OAUTH_HOST',
  'AGENTRUNS_OAUTH_CLIENT_ID',
] as const;

export type RuntimeEnvironmentKey = (typeof RUNTIME_ENVIRONMENT_KEYS)[number];
export type RuntimeEnvironmentOverrides = Partial<Record<RuntimeEnvironmentKey, string>>;

export interface RuntimeEnvironmentState {
  available: boolean;
  enabled: boolean;
  overrides: RuntimeEnvironmentOverrides;
  appliedEnabled: boolean;
  appliedOverrides: RuntimeEnvironmentOverrides;
  loadError?: string;
  rawJson?: string;
}

export interface RuntimeEnvironmentSaveInput {
  enabled: boolean;
  rawJson: string;
}

export type RuntimeEnvironmentValidationCode =
  | 'invalid-json'
  | 'invalid-shape'
  | 'empty-overrides'
  | 'unknown-key'
  | 'invalid-home'
  | 'invalid-url';

export type RuntimeEnvironmentSaveResult =
  | { status: 'relaunching'; state: RuntimeEnvironmentState }
  | { status: 'saved'; state: RuntimeEnvironmentState }
  | { status: 'cancelled' }
  | { status: 'unavailable' }
  | {
      status: 'invalid';
      code: RuntimeEnvironmentValidationCode;
      message: string;
      field?: string;
    }
  | { status: 'error'; error: string };

export interface RuntimeEnvironmentBridge {
  getRuntimeEnvironmentState: () => Promise<RuntimeEnvironmentState>;
  saveRuntimeEnvironment: (input: RuntimeEnvironmentSaveInput) => Promise<RuntimeEnvironmentSaveResult>;
}

const VALIDATION_CODES = new Set<string>([
  'invalid-json',
  'invalid-shape',
  'empty-overrides',
  'unknown-key',
  'invalid-home',
  'invalid-url',
]);

export function isRuntimeEnvironmentKey(value: string): value is RuntimeEnvironmentKey {
  return (RUNTIME_ENVIRONMENT_KEYS as readonly string[]).includes(value);
}

export function normalizePortableHomeSyntax(value: string): string | null {
  if (value === '~' || value === '$HOME' || value === '${HOME}' || /^%USERPROFILE%$/i.test(value)) {
    return '~';
  }
  const portablePrefix = /^(?:~|\$HOME|\$\{HOME\}|%USERPROFILE%)([\\/].*)$/i.exec(value);
  if (portablePrefix?.[1] !== undefined) {
    const rest = portablePrefix[1].slice(1).replaceAll('\\', '/');
    return rest === '' ? '~' : `~/${rest}`;
  }
  return null;
}

export function asRuntimeEnvironmentOverrides(value: unknown): RuntimeEnvironmentOverrides | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const overrides: RuntimeEnvironmentOverrides = {};
  for (const [key, item] of Object.entries(value)) {
    if (!isRuntimeEnvironmentKey(key) || typeof item !== 'string') return null;
    overrides[key] = item;
  }
  return overrides;
}

export function asRuntimeEnvironmentState(value: unknown): RuntimeEnvironmentState | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate['available'] !== 'boolean' ||
    typeof candidate['enabled'] !== 'boolean' ||
    typeof candidate['appliedEnabled'] !== 'boolean'
  ) {
    return null;
  }
  const overrides = asRuntimeEnvironmentOverrides(candidate['overrides']);
  const appliedOverrides = asRuntimeEnvironmentOverrides(candidate['appliedOverrides']);
  if (overrides === null || appliedOverrides === null) return null;
  return {
    available: candidate['available'],
    enabled: candidate['enabled'],
    overrides,
    appliedEnabled: candidate['appliedEnabled'],
    appliedOverrides,
    ...(typeof candidate['loadError'] === 'string' ? { loadError: candidate['loadError'] } : {}),
    ...(typeof candidate['rawJson'] === 'string' ? { rawJson: candidate['rawJson'] } : {}),
  };
}

export function asRuntimeEnvironmentSaveResult(value: unknown): RuntimeEnvironmentSaveResult | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Record<string, unknown>;
  const status = candidate['status'];
  if (status === 'cancelled' || status === 'unavailable') return { status };
  if (status === 'error' && typeof candidate['error'] === 'string') {
    return { status: 'error', error: candidate['error'] };
  }
  if (status === 'relaunching' || status === 'saved') {
    const state = asRuntimeEnvironmentState(candidate['state']);
    return state === null ? null : { status, state };
  }
  if (
    status === 'invalid' &&
    typeof candidate['code'] === 'string' &&
    VALIDATION_CODES.has(candidate['code']) &&
    typeof candidate['message'] === 'string'
  ) {
    return {
      status: 'invalid',
      code: candidate['code'] as RuntimeEnvironmentValidationCode,
      message: candidate['message'],
      ...(typeof candidate['field'] === 'string' ? { field: candidate['field'] } : {}),
    };
  }
  return null;
}
