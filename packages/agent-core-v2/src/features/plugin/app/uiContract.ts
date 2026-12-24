import { z } from 'zod';

export const CURRENT_PLUGIN_API_VERSION = 1;

export const PluginApiVersionSchema = z.number().int().positive();

export const PLUGIN_SANDBOX_PERMISSIONS = [
  'clipboardRead',
  'clipboardWrite',
  'downloads',
  'media',
  'openExternal',
] as const;

export type PluginSandboxPermission = (typeof PLUGIN_SANDBOX_PERMISSIONS)[number];

export const PluginSandboxPermissionSchema = z.enum(PLUGIN_SANDBOX_PERMISSIONS);

export const PLUGIN_PERMISSION_SCOPES = [
  'session:read',
  'session:write',
  'session:interactions',
  'workspace:read',
  'workspace:sessions',
  'workspace:all',
  'tools:register',
  'hooks:register',
  'commands:register',
  'mentions:register',
  'plugins:manage',
] as const;

export type PluginPermissionScope = (typeof PLUGIN_PERMISSION_SCOPES)[number];

export const PluginPermissionScopeSchema = z.enum(PLUGIN_PERMISSION_SCOPES);

export const PLUGIN_UI_KIMI_PERMISSIONS = PLUGIN_PERMISSION_SCOPES;
export type PluginUiKimiPermission = PluginPermissionScope;
export const PluginUiKimiPermissionSchema = PluginPermissionScopeSchema;

export const PLUGIN_TRUST_LEVELS = ['sandbox', 'local-process'] as const;
export type PluginTrustLevel = (typeof PLUGIN_TRUST_LEVELS)[number];
export const PluginTrustLevelSchema = z.enum(PLUGIN_TRUST_LEVELS);

export const PLUGIN_UI_SETTING_TYPES = ['string', 'number', 'boolean', 'select', 'secret'] as const;
export type PluginUiSettingType = (typeof PLUGIN_UI_SETTING_TYPES)[number];
export const PluginUiSettingTypeSchema = z.enum(PLUGIN_UI_SETTING_TYPES);

const FORBIDDEN_ORIGIN_CHARS_RE = /[\s\x00-\x1f\x7f;,'"`\\?#@]/;
const WILDCARD_HTTPS_ORIGIN_RE =
  /^https:\/\/\*\.([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)(?::([1-9]\d{0,4}))?$/i;
const LEADING_ZERO_PORT_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/]*:0\d*(?:$|\/)/;

function stripRootOriginWildcardSuffix(raw: string): string {
  const schemeIdx = raw.indexOf('://');
  if (schemeIdx === -1) return raw;
  const firstSlashAfterHost = raw.indexOf('/', schemeIdx + 3);
  if (firstSlashAfterHost === -1) return raw;
  const tail = raw.slice(firstSlashAfterHost);
  if (tail === '/*' || tail === '/') {
    return raw.slice(0, firstSlashAfterHost);
  }
  return raw;
}

export function normalizePluginNetworkOrigin(raw: string): string | undefined {
  if (typeof raw !== 'string' || raw.length === 0) return undefined;
  if (FORBIDDEN_ORIGIN_CHARS_RE.test(raw)) {
    return undefined;
  }

  const candidate = stripRootOriginWildcardSuffix(raw);

  if (candidate.includes('*')) {
    const wildcard = WILDCARD_HTTPS_ORIGIN_RE.exec(candidate);
    if (wildcard === null) return undefined;
    const domain = wildcard[1]!.toLowerCase();
    if (
      domain
        .split('.')
        .some((label) => label.length === 0 || label.startsWith('-') || label.endsWith('-'))
    ) {
      return undefined;
    }
    const port = wildcard[2];
    if (port !== undefined) {
      const portNum = Number(port);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return undefined;
      return portNum === 443 ? `https://*.${domain}` : `https://*.${domain}:${portNum}`;
    }
    return `https://*.${domain}`;
  }

  if (LEADING_ZERO_PORT_RE.test(candidate)) {
    return undefined;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return undefined;
  }

  if (parsed.username !== '' || parsed.password !== '') return undefined;
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') return undefined;
  if (candidate.endsWith('/')) return undefined;
  if (parsed.hostname === '' || parsed.hostname.includes('*')) return undefined;
  if (parsed.port !== '') {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return undefined;
  }

  if (parsed.protocol === 'https:') {
    return parsed.origin;
  }

  if (parsed.protocol === 'http:') {
    if (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
      return undefined;
    }
    return parsed.origin;
  }

  return undefined;
}

export function isValidPluginNetworkOrigin(raw: string): boolean {
  return normalizePluginNetworkOrigin(raw) !== undefined;
}

export const PluginUiNetworkOriginSchema = z
  .string()
  .min(1)
  .refine(isValidPluginNetworkOrigin, {
    error:
      'Network origin must be a valid https:// origin (or strict https://*.domain.tld subdomain wildcard) or http://localhost / http://127.0.0.1 origin without whitespace, control characters, subpaths, query, hash, or port 0',
  })
  .transform((value) => normalizePluginNetworkOrigin(value)!);

export const PluginPermissionsSchema = z
  .object({
    network: z.array(PluginUiNetworkOriginSchema).optional(),
    sandbox: z.array(PluginSandboxPermissionSchema).optional(),
    scopes: z.array(PluginPermissionScopeSchema).optional(),
  })
  .strict();

export interface PluginUiPermissions {
  readonly network?: readonly string[];
  readonly sandbox?: readonly PluginSandboxPermission[];
  readonly scopes?: readonly PluginPermissionScope[];
}

export const PluginUiPermissionsSchema = PluginPermissionsSchema;

export const PluginUiSettingOptionSchema = z
  .object({
    label: z.string().trim().min(1),
    value: z.string(),
  })
  .strict();

export type PluginUiSettingOption = z.infer<typeof PluginUiSettingOptionSchema>;

export const PluginUiSettingSchema = z
  .object({
    key: z
      .string()
      .trim()
      .min(1)
      .regex(/^[A-Za-z0-9_.-]+$/),
    title: z.string().trim().min(1),
    description: z.string().optional(),
    type: PluginUiSettingTypeSchema,
    default: z.union([z.string(), z.number(), z.boolean()]).optional(),
    options: z.array(PluginUiSettingOptionSchema).optional(),
  })
  .strict()
  .superRefine((setting, ctx) => {
    if (setting.type === 'select') {
      if (setting.options === undefined || setting.options.length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['options'],
          message: 'Select setting requires a non-empty options array',
        });
      } else if (
        setting.default !== undefined &&
        (typeof setting.default !== 'string' ||
          !setting.options.some((opt) => opt.value === setting.default))
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['default'],
          message: 'Select setting default must match one of options[].value',
        });
      }
    } else if (setting.options !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'Only select settings may specify options',
      });
    }

    if (setting.type === 'boolean' && setting.default !== undefined && typeof setting.default !== 'boolean') {
      ctx.addIssue({
        code: 'custom',
        path: ['default'],
        message: 'Boolean setting default must be a boolean',
      });
    }

    if (
      setting.type === 'number' &&
      setting.default !== undefined &&
      (typeof setting.default !== 'number' || !Number.isFinite(setting.default))
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['default'],
        message: 'Number setting default must be a finite number',
      });
    }

    if (setting.type === 'string' && setting.default !== undefined && typeof setting.default !== 'string') {
      ctx.addIssue({
        code: 'custom',
        path: ['default'],
        message: 'String setting default must be a string',
      });
    }

    if (setting.type === 'secret' && setting.default !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['default'],
        message: 'Secret setting must not declare a default value in manifest',
      });
    }
  });

export type PluginUiSetting = z.infer<typeof PluginUiSettingSchema>;

export const PluginUiSettingsArraySchema = z.array(PluginUiSettingSchema).superRefine((items, ctx) => {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    if (seen.has(item.key)) {
      ctx.addIssue({
        code: 'custom',
        path: [index, 'key'],
        message: `Duplicate setting key "${item.key}"`,
      });
    }
    seen.add(item.key);
  });
});

const contributionIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.:-]+$/);

export const PluginContributedPageSchema = z
  .object({
    id: contributionIdSchema,
    title: z.string().trim().min(1),
    icon: z.string().trim().min(1).optional(),
    url: z.string().trim().min(1).optional(),
  })
  .strict();
export type PluginContributedPage = z.infer<typeof PluginContributedPageSchema>;

export const PluginContributedPanelSchema = PluginContributedPageSchema.extend({
  expandable: z.boolean().optional(),
  keepAlive: z.boolean().optional(),
}).strict();
export type PluginContributedPanel = z.infer<typeof PluginContributedPanelSchema>;

export const PluginContributedSessionCardSchema = z
  .object({
    id: contributionIdSchema,
    title: z.string().trim().min(1),
    url: z.string().trim().min(1).optional(),
    order: z.number().optional(),
    collapsed: z.boolean().optional(),
  })
  .strict();
export type PluginContributedSessionCard = z.infer<typeof PluginContributedSessionCardSchema>;

export function isValidPluginMarketplaceUrl(raw: string): boolean {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 2048) return false;
  if (/[\s\x00-\x1f\x7f\\]/.test(raw)) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  return (
    (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
    parsed.hostname !== '' &&
    parsed.username === '' &&
    parsed.password === ''
  );
}

export const PluginContributedMarketplaceSchema = z
  .object({
    id: contributionIdSchema,
    title: z.string().trim().min(1),
    url: z
      .string()
      .trim()
      .refine(isValidPluginMarketplaceUrl, {
        error:
          'Marketplace url must be an http:// or https:// URL without credentials, whitespace, or control characters',
      }),
    page: contributionIdSchema.optional(),
  })
  .strict();
export type PluginContributedMarketplace = z.infer<typeof PluginContributedMarketplaceSchema>;

export const PluginMainEntrySchema = z
  .string()
  .trim()
  .min(1)
  .refine((val) => val.startsWith('./') && /\.(?:m?js)$/i.test(val), {
    error: '"main" must start with "./" and end with ".js" or ".mjs"',
  });

export interface PluginUiManifest {
  readonly apiVersion?: number;
  readonly main?: string;
  readonly entryPath?: string;
  readonly displayName?: string;
  readonly icon?: string;
  readonly pages?: readonly PluginContributedPage[];
  readonly panels?: readonly PluginContributedPanel[];
  readonly sessionCards?: readonly PluginContributedSessionCard[];
  readonly marketplaces?: readonly PluginContributedMarketplace[];
  readonly permissions?: PluginUiPermissions;
  readonly settings?: readonly PluginUiSetting[];
  readonly trustLevel?: PluginTrustLevel;
}

export interface PluginApiVersionCompatibility {
  readonly compatible: boolean;
  readonly required?: string;
  readonly hostVersion?: string;
}

export function isPluginApiVersionSupported(apiVersion: number | undefined): boolean {
  if (apiVersion === undefined) return true;
  return Number.isInteger(apiVersion) && apiVersion >= 1 && apiVersion <= CURRENT_PLUGIN_API_VERSION;
}

export function checkPluginApiVersionCompatibility(
  apiVersion: number | undefined,
  hostVersion?: string,
): PluginApiVersionCompatibility {
  if (apiVersion === undefined) {
    return { compatible: true, hostVersion };
  }
  if (!Number.isInteger(apiVersion) || apiVersion < 1) {
    return {
      compatible: false,
      required: `apiVersion ${String(apiVersion)}`,
      hostVersion,
    };
  }
  if (apiVersion > CURRENT_PLUGIN_API_VERSION) {
    return {
      compatible: false,
      required: `apiVersion ${apiVersion}`,
      hostVersion,
    };
  }
  return {
    compatible: true,
    required: `apiVersion ${apiVersion}`,
    hostVersion,
  };
}

function uniqueNormalizedOrigins(items?: readonly string[]): readonly string[] | undefined {
  if (items === undefined) return undefined;
  const normalized = [
    ...new Set(items.map(normalizePluginNetworkOrigin).filter((v): v is string => v !== undefined)),
  ];
  return normalized.length > 0 ? normalized : undefined;
}

function uniqueItems<T extends string>(
  items: readonly T[] | undefined,
  allowed: ReadonlySet<string>,
): readonly T[] | undefined {
  if (items === undefined) return undefined;
  const filtered = [...new Set(items.filter((item) => allowed.has(item)))];
  return filtered.length > 0 ? filtered : undefined;
}

const ALLOWED_SANDBOX_SET: ReadonlySet<string> = new Set(PLUGIN_SANDBOX_PERMISSIONS);
const ALLOWED_SCOPE_SET: ReadonlySet<string> = new Set(PLUGIN_PERMISSION_SCOPES);

function coerceLegacyScopeName(raw: unknown): PluginPermissionScope | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (ALLOWED_SCOPE_SET.has(trimmed)) return trimmed as PluginPermissionScope;
  if (trimmed.includes('.')) {
    const colonized = trimmed.replaceAll('.', ':');
    if (ALLOWED_SCOPE_SET.has(colonized)) return colonized as PluginPermissionScope;
  }
  return undefined;
}

export function normalizeLegacyUiPermissions(raw: unknown): PluginUiPermissions {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {};
  }
  const obj = raw as Record<string, unknown>;
  const rawNetwork = Array.isArray(obj['network'])
    ? obj['network'].filter((item): item is string => typeof item === 'string')
    : undefined;

  const sandboxCandidates: PluginSandboxPermission[] = [];
  if (Array.isArray(obj['sandbox'])) {
    for (const item of obj['sandbox']) {
      if (typeof item === 'string' && ALLOWED_SANDBOX_SET.has(item)) {
        sandboxCandidates.push(item as PluginSandboxPermission);
      }
    }
  }
  if (obj['clipboard'] === true) {
    sandboxCandidates.push('clipboardRead', 'clipboardWrite');
  }
  for (const perm of PLUGIN_SANDBOX_PERMISSIONS) {
    if (obj[perm] === true) {
      sandboxCandidates.push(perm);
    }
  }

  const scopeCandidates: PluginPermissionScope[] = [];
  for (const key of ['scopes', 'kimi'] as const) {
    const arr = obj[key];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      const coerced = coerceLegacyScopeName(item);
      if (coerced !== undefined) {
        scopeCandidates.push(coerced);
      }
    }
  }

  return normalizeUiPermissions({
    ...(rawNetwork !== undefined ? { network: rawNetwork } : {}),
    ...(sandboxCandidates.length > 0 ? { sandbox: sandboxCandidates } : {}),
    ...(scopeCandidates.length > 0 ? { scopes: scopeCandidates } : {}),
  });
}

export function normalizeUiPermissions(input?: PluginUiPermissions): PluginUiPermissions {
  if (input === undefined) return {};
  const record = input as unknown as Record<string, unknown>;
  if (
    record['openExternal'] !== undefined ||
    record['clipboard'] !== undefined ||
    record['kimi'] !== undefined
  ) {
    return normalizeLegacyUiPermissions(input);
  }
  const network = uniqueNormalizedOrigins(input.network);
  const sandbox = uniqueItems(input.sandbox, ALLOWED_SANDBOX_SET);
  const scopes = uniqueItems(input.scopes, ALLOWED_SCOPE_SET);

  return {
    ...(network !== undefined ? { network } : {}),
    ...(sandbox !== undefined ? { sandbox } : {}),
    ...(scopes !== undefined ? { scopes } : {}),
  };
}

export function computeDeclaredMandatoryPermissions(
  declaredInput?: PluginUiPermissions,
): PluginUiPermissions {
  return normalizeUiPermissions(declaredInput);
}

function toPermissionLookupSets(perms: PluginUiPermissions) {
  return {
    network: new Set(perms.network ?? []),
    sandbox: new Set(perms.sandbox ?? []),
    scopes: new Set(perms.scopes ?? []),
  };
}

export function computePendingUiPermissions(
  declaredInput?: PluginUiPermissions,
  grantedInput?: PluginUiPermissions,
): PluginUiPermissions {
  const declared = computeDeclaredMandatoryPermissions(declaredInput);
  const grantedSets = toPermissionLookupSets(normalizeUiPermissions(grantedInput));

  return normalizeUiPermissions({
    network: (declared.network ?? []).filter((origin) => !grantedSets.network.has(origin)),
    sandbox: (declared.sandbox ?? []).filter((item) => !grantedSets.sandbox.has(item)),
    scopes: (declared.scopes ?? []).filter((item) => !grantedSets.scopes.has(item)),
  });
}

export function hasPendingUiPermissions(pending: PluginUiPermissions): boolean {
  return (
    (pending.network !== undefined && pending.network.length > 0) ||
    (pending.sandbox !== undefined && pending.sandbox.length > 0) ||
    (pending.scopes !== undefined && pending.scopes.length > 0)
  );
}

export function mergeUiPermissions(
  leftInput?: PluginUiPermissions,
  rightInput?: PluginUiPermissions,
): PluginUiPermissions {
  const left = normalizeUiPermissions(leftInput);
  const right = normalizeUiPermissions(rightInput);
  return normalizeUiPermissions({
    network: [...(left.network ?? []), ...(right.network ?? [])],
    sandbox: [...(left.sandbox ?? []), ...(right.sandbox ?? [])],
    scopes: [...(left.scopes ?? []), ...(right.scopes ?? [])],
  });
}

export function computeEffectiveUiPermissions(
  declaredInput?: PluginUiPermissions,
  grantedInput?: PluginUiPermissions,
  disabledCapabilities: readonly string[] = [],
): PluginUiPermissions {
  const declared = normalizeUiPermissions(declaredInput);
  const granted = normalizeUiPermissions(grantedInput);
  const disabled = new Set(disabledCapabilities);

  const grantedNetwork = new Set(granted.network ?? []);
  const grantedSandbox = new Set(granted.sandbox ?? []);
  const grantedScopes = new Set(granted.scopes ?? []);

  const network = disabled.has('network')
    ? []
    : (declared.network ?? []).filter(
        (origin) => grantedNetwork.has(origin) && !disabled.has(`network:${origin}`),
      );

  const sandbox = (declared.sandbox ?? []).filter(
    (perm) =>
      grantedSandbox.has(perm) &&
      !disabled.has(`sandbox:${perm}`) &&
      !disabled.has(perm) &&
      !((perm === 'clipboardRead' || perm === 'clipboardWrite') && disabled.has('clipboard')),
  );

  const scopes = (declared.scopes ?? []).filter(
    (scope) => grantedScopes.has(scope) && !disabled.has(scope),
  );

  return normalizeUiPermissions({
    network,
    sandbox,
    scopes,
  });
}

export interface BuildPluginAssetCspOptions {
  readonly scriptNonce?: string;
  readonly allowBlobScript?: boolean;
}

const VALID_CSP_SCRIPT_NONCE_RE = /^[A-Za-z0-9+/_=-]{8,256}$/;

export function buildPluginAssetCsp(
  effectivePermissions?: PluginUiPermissions,
  options?: BuildPluginAssetCspOptions,
): string {
  const normalized = normalizeUiPermissions(effectivePermissions);
  const networkOrigins = normalized.network ?? [];

  const connectSources: string[] = [];
  for (const origin of networkOrigins) {
    if (!connectSources.includes(origin)) connectSources.push(origin);
    const wsEquiv = toWebSocketOrigin(origin);
    if (wsEquiv !== undefined && !connectSources.includes(wsEquiv)) {
      connectSources.push(wsEquiv);
    }
  }

  const scriptSources = ["'self'", "'wasm-unsafe-eval'"];
  if (
    typeof options?.scriptNonce === 'string' &&
    VALID_CSP_SCRIPT_NONCE_RE.test(options.scriptNonce)
  ) {
    scriptSources.push(`'nonce-${options.scriptNonce}'`);
  }
  if (options?.allowBlobScript === true) {
    scriptSources.push('blob:');
  }

  const imgExtra = networkOrigins.length > 0 ? ` ${networkOrigins.join(' ')}` : '';
  const connectExtra = connectSources.length > 0 ? ` ${connectSources.join(' ')}` : '';

  return [
    "default-src 'none'",
    `script-src ${scriptSources.join(' ')}`,
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${imgExtra}`,
    "font-src 'self' data:",
    `connect-src 'self'${connectExtra}`,
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

function toWebSocketOrigin(origin: string): string | undefined {
  if (origin.startsWith('https://')) {
    return `wss://${origin.slice('https://'.length)}`;
  }
  if (origin.startsWith('http://')) {
    return `ws://${origin.slice('http://'.length)}`;
  }
  return undefined;
}

export function isUrlAllowedAgainstOriginList(
  targetUrl: string,
  allowedOrigins: readonly string[] | undefined,
): boolean {
  if (allowedOrigins === undefined || allowedOrigins.length === 0) return false;
  let url: URL;
  try {
    url = new URL(targetUrl);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.username !== '' || url.password !== '') return false;
  const targetOrigin = url.origin.toLowerCase();
  const targetHost = url.hostname.toLowerCase();
  const targetPort = url.port || (url.protocol === 'https:' ? '443' : '80');

  for (const rawAllowed of allowedOrigins) {
    const allowed = normalizePluginNetworkOrigin(rawAllowed);
    if (allowed === undefined) continue;
    if (allowed.startsWith('https://*.')) {
      if (url.protocol !== 'https:') continue;
      const tail = allowed.slice('https://*.'.length);
      const [domain, allowedPort = '443'] = tail.split(':');
      if (
        domain !== undefined &&
        targetPort === allowedPort &&
        targetHost.length > domain.length + 1 &&
        targetHost.endsWith(`.${domain}`)
      ) {
        return true;
      }
      continue;
    }
    if (allowed.toLowerCase() === targetOrigin) return true;
  }
  return false;
}

export function hasAsciiControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function isCredentialFreeHttpUrl(value: string): boolean {
  if (
    value.includes('\\') ||
    hasAsciiControlCharacter(value) ||
    !/^https?:\/\/[^/?#\s]/i.test(value)
  ) {
    return false;
  }
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === 'https:' || parsed.protocol === 'http:') &&
      parsed.hostname !== '' &&
      parsed.username === '' &&
      parsed.password === ''
    );
  } catch {
    return false;
  }
}

export function isPluginNetworkFetchUrlAllowed(
  targetUrl: string,
  effectivePermissions?: PluginUiPermissions,
): boolean {
  const origins = normalizeUiPermissions(effectivePermissions).network;
  return isUrlAllowedAgainstOriginList(targetUrl, origins);
}

export const PLUGIN_MAX_MAINTAINERS = 20;
export const PLUGIN_MAINTAINER_NAME_MAX_LENGTH = 128;
const PLUGIN_AVATAR_HTTP_MAX_LENGTH = 2048;
const PLUGIN_AVATAR_DATA_MAX_BYTES = 256 * 1024;
const SAFE_MAINTAINER_DATA_AVATAR_RE =
  /^data:image\/(?:svg\+xml|png|jpeg|jpg|gif|webp|avif|x-icon|vnd\.microsoft\.icon);(?:base64,[A-Za-z0-9+/=]+|utf8,.+)$/;

export interface NormalizedPluginMaintainerProfile {
  readonly name: string;
  readonly avatarUrl?: string;
}

export interface NormalizedPluginMaintainers {
  readonly maintainers: readonly string[];
  readonly maintainerProfiles: readonly NormalizedPluginMaintainerProfile[];
}

export interface NormalizePluginMaintainersInput {
  readonly maintainers?: unknown;
  readonly maintainerProfiles?: unknown;
  readonly fallbackAuthor?: unknown;
  readonly fallbackDeveloperName?: unknown;
}

function isMaintainerRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizePluginMaintainerName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > PLUGIN_MAINTAINER_NAME_MAX_LENGTH ||
    hasAsciiControlCharacter(trimmed)
  ) {
    return undefined;
  }
  return trimmed;
}

export function normalizePluginMaintainerAvatarUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || hasAsciiControlCharacter(trimmed)) return undefined;
  if (trimmed.startsWith('data:')) {
    if (
      trimmed.length > PLUGIN_AVATAR_DATA_MAX_BYTES ||
      Buffer.byteLength(trimmed, 'utf8') > PLUGIN_AVATAR_DATA_MAX_BYTES
    ) {
      return undefined;
    }
    return SAFE_MAINTAINER_DATA_AVATAR_RE.test(trimmed) ? trimmed : undefined;
  }
  if (trimmed.length > PLUGIN_AVATAR_HTTP_MAX_LENGTH) return undefined;
  return isCredentialFreeHttpUrl(trimmed) ? trimmed : undefined;
}

export function normalizePluginMaintainerProfiles(
  input: NormalizePluginMaintainersInput,
): NormalizedPluginMaintainers | undefined {
  interface PoolProfile {
    readonly name: string;
    readonly avatarUrl?: string;
    readonly keys: readonly string[];
    consumed: boolean;
  }

  const profilePool: PoolProfile[] = [];
  if (Array.isArray(input.maintainerProfiles)) {
    for (const item of input.maintainerProfiles) {
      if (typeof item === 'string') {
        const name = normalizePluginMaintainerName(item);
        if (name !== undefined) {
          profilePool.push({ name, keys: [name], consumed: false });
        }
        continue;
      }
      if (!isMaintainerRecord(item)) continue;
      const id = normalizePluginMaintainerName(item['id']);
      const rawName = normalizePluginMaintainerName(item['name']);
      const displayName =
        normalizePluginMaintainerName(item['displayName']) ??
        normalizePluginMaintainerName(item['display_name']);
      const name = displayName ?? rawName ?? id;
      if (name === undefined) continue;
      const avatarUrl = normalizePluginMaintainerAvatarUrl(
        item['avatarUrl'] ?? item['avatar_url'] ?? item['avatar'],
      );
      const keys = [id, rawName, displayName].filter((v): v is string => v !== undefined);
      profilePool.push({
        name,
        ...(avatarUrl !== undefined ? { avatarUrl } : {}),
        keys,
        consumed: false,
      });
    }
  }

  const findMatchingProfile = (candidates: readonly (string | undefined)[]): PoolProfile | undefined => {
    const valid = candidates.filter((v): v is string => v !== undefined);
    if (valid.length === 0) return undefined;
    for (const candidate of valid) {
      const exact = profilePool.find((entry) => entry.keys.includes(candidate));
      if (exact !== undefined) return exact;
    }
    for (const candidate of valid) {
      const lower = candidate.toLowerCase();
      const ci = profilePool.find((entry) => entry.keys.some((key) => key.toLowerCase() === lower));
      if (ci !== undefined) return ci;
    }
    return undefined;
  };

  const out: Array<{ name: string; avatarUrl?: string }> = [];
  const indexByName = new Map<string, number>();

  const appendOrMerge = (name: string, avatarUrl: string | undefined): void => {
    const existingIndex = indexByName.get(name);
    if (existingIndex !== undefined) {
      const existing = out[existingIndex]!;
      if (existing.avatarUrl === undefined && avatarUrl !== undefined) {
        out[existingIndex] = { name: existing.name, avatarUrl };
      }
      return;
    }
    if (out.length >= PLUGIN_MAX_MAINTAINERS) return;
    indexByName.set(name, out.length);
    out.push(avatarUrl !== undefined ? { name, avatarUrl } : { name });
  };

  if (Array.isArray(input.maintainers)) {
    for (const item of input.maintainers) {
      if (typeof item === 'string') {
        const rawName = normalizePluginMaintainerName(item);
        if (rawName === undefined) continue;
        const matched = findMatchingProfile([rawName]);
        if (matched !== undefined) {
          matched.consumed = true;
          appendOrMerge(matched.name, matched.avatarUrl);
        } else {
          appendOrMerge(rawName, undefined);
        }
        continue;
      }
      if (!isMaintainerRecord(item)) continue;
      const id = normalizePluginMaintainerName(item['id']);
      const rawName = normalizePluginMaintainerName(item['name']);
      const displayName =
        normalizePluginMaintainerName(item['displayName']) ??
        normalizePluginMaintainerName(item['display_name']);
      const candidateName = displayName ?? rawName ?? id;
      if (candidateName === undefined) continue;
      const inlineAvatar = normalizePluginMaintainerAvatarUrl(
        item['avatar'] ?? item['avatarUrl'] ?? item['avatar_url'],
      );
      const matched = findMatchingProfile([id, rawName, displayName]);
      if (matched !== undefined) {
        matched.consumed = true;
        appendOrMerge(displayName ?? matched.name, inlineAvatar ?? matched.avatarUrl);
      } else {
        appendOrMerge(candidateName, inlineAvatar);
      }
    }
  }

  for (const entry of profilePool) {
    if (entry.consumed) continue;
    appendOrMerge(entry.name, entry.avatarUrl);
  }

  if (out.length === 0) {
    const rawAuthor = input.fallbackAuthor;
    if (typeof rawAuthor === 'string') {
      const authorName = normalizePluginMaintainerName(rawAuthor);
      if (authorName !== undefined) appendOrMerge(authorName, undefined);
    } else if (isMaintainerRecord(rawAuthor)) {
      const authorName = normalizePluginMaintainerName(rawAuthor['name']);
      const authorAvatar = normalizePluginMaintainerAvatarUrl(
        rawAuthor['avatar'] ?? rawAuthor['avatarUrl'] ?? rawAuthor['avatar_url'],
      );
      if (authorName !== undefined) appendOrMerge(authorName, authorAvatar);
    }
  }

  if (out.length === 0) {
    const devName = normalizePluginMaintainerName(input.fallbackDeveloperName);
    if (devName !== undefined) appendOrMerge(devName, undefined);
  }

  if (out.length === 0) return undefined;
  return {
    maintainers: out.map((entry) => entry.name),
    maintainerProfiles: out,
  };
}
