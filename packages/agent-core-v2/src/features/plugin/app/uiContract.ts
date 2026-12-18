import { z } from 'zod';

export const PLUGIN_UI_KIMI_PERMISSIONS = [
  'ui:page',
  'ui:panel',
  'ui:session-card',
  'session:read',
  'session:write',
  'session:source',
  'workspace:read',
  'workspace:write',
  'workspace:all',
  'tools:register',
  'hooks:register',
  'commands:register',
  'mention:register',
  'process:node',
] as const;

export type PluginUiKimiPermission = (typeof PLUGIN_UI_KIMI_PERMISSIONS)[number];

export const PluginUiKimiPermissionSchema = z.enum(PLUGIN_UI_KIMI_PERMISSIONS);

export const PLUGIN_UI_SETTING_TYPES = ['string', 'boolean', 'select', 'secret'] as const;

export type PluginUiSettingType = (typeof PLUGIN_UI_SETTING_TYPES)[number];

export const PluginUiSettingTypeSchema = z.enum(PLUGIN_UI_SETTING_TYPES);

export function normalizePluginNetworkOrigin(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.includes(' ') || trimmed.includes('?') || trimmed.includes('#') || trimmed.includes('@')) {
    return undefined;
  }

  const wildcardHttps = /^https:\/\/\*\.([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)(?::(\d{1,5}))?$/.exec(
    trimmed,
  );
  if (wildcardHttps !== null) {
    const domain = wildcardHttps[1]!.toLowerCase();
    const port = wildcardHttps[2];
    if (port !== undefined) {
      const portNum = Number(port);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return undefined;
      return portNum === 443 ? `https://*.${domain}` : `https://*.${domain}:${portNum}`;
    }
    return `https://*.${domain}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }

  if (parsed.username !== '' || parsed.password !== '') return undefined;
  if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') return undefined;
  if (trimmed.endsWith('/')) return undefined;
  if (parsed.hostname === '' || parsed.hostname === '*') return undefined;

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
  .trim()
  .min(1)
  .refine(isValidPluginNetworkOrigin, {
    error:
      'Network origin must be an https:// origin or http://localhost / http://127.0.0.1 origin without path, query, or hash',
  })
  .transform((value) => normalizePluginNetworkOrigin(value)!);

export const PluginUiPermissionsSchema = z
  .object({
    network: z.array(PluginUiNetworkOriginSchema).optional(),
    clipboard: z.boolean().optional(),
    downloads: z.boolean().optional(),
    media: z.boolean().optional(),
    openExternal: z.boolean().optional(),
    kimi: z.array(PluginUiKimiPermissionSchema).optional(),
  })
  .strict();

export type PluginUiPermissions = {
  readonly network?: readonly string[];
  readonly clipboard?: boolean;
  readonly downloads?: boolean;
  readonly media?: boolean;
  readonly openExternal?: boolean;
  readonly kimi?: readonly PluginUiKimiPermission[];
};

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
    default: z.union([z.string(), z.boolean()]).optional(),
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

export const PluginUiManifestFileSchema = z
  .object({
    main: z
      .string()
      .trim()
      .min(1)
      .refine((val) => val.startsWith('./') && /\.(?:m?js)$/i.test(val), {
        error: '"ui.main" must start with "./" and end with ".js" or ".mjs"',
      }),
    permissions: PluginUiPermissionsSchema.optional(),
    settings: PluginUiSettingsArraySchema.optional(),
  })
  .strict();

export interface PluginUiManifest {
  readonly main: string;
  readonly entryPath: string;
  readonly permissions?: PluginUiPermissions;
  readonly settings?: readonly PluginUiSetting[];
}

export function normalizeUiPermissions(input?: PluginUiPermissions): PluginUiPermissions {
  if (input === undefined) return {};
  const network =
    input.network === undefined
      ? undefined
      : [...new Set(input.network.map(normalizePluginNetworkOrigin).filter((v): v is string => v !== undefined))];
  const kimi = input.kimi === undefined ? undefined : [...new Set(input.kimi)];
  const out: {
    network?: readonly string[];
    clipboard?: boolean;
    downloads?: boolean;
    media?: boolean;
    openExternal?: boolean;
    kimi?: readonly PluginUiKimiPermission[];
  } = {};
  if (network !== undefined && network.length > 0) out.network = network;
  if (input.clipboard === true) out.clipboard = true;
  if (input.downloads === true) out.downloads = true;
  if (input.media === true) out.media = true;
  if (input.openExternal === true) out.openExternal = true;
  if (kimi !== undefined && kimi.length > 0) out.kimi = kimi;
  return out;
}

export function computePendingUiPermissions(
  declaredInput?: PluginUiPermissions,
  grantedInput?: PluginUiPermissions,
): PluginUiPermissions {
  const declared = normalizeUiPermissions(declaredInput);
  const granted = normalizeUiPermissions(grantedInput);
  const grantedNetwork = new Set(granted.network ?? []);
  const grantedKimi = new Set(granted.kimi ?? []);

  const network = (declared.network ?? []).filter((origin) => !grantedNetwork.has(origin));
  const kimi = (declared.kimi ?? []).filter((perm) => !grantedKimi.has(perm));

  const pending: {
    network?: readonly string[];
    clipboard?: boolean;
    downloads?: boolean;
    media?: boolean;
    openExternal?: boolean;
    kimi?: readonly PluginUiKimiPermission[];
  } = {};

  if (network.length > 0) pending.network = network;
  if (declared.clipboard === true && granted.clipboard !== true) pending.clipboard = true;
  if (declared.downloads === true && granted.downloads !== true) pending.downloads = true;
  if (declared.media === true && granted.media !== true) pending.media = true;
  if (declared.openExternal === true && granted.openExternal !== true) pending.openExternal = true;
  if (kimi.length > 0) pending.kimi = kimi;
  return pending;
}

export function hasPendingUiPermissions(pending: PluginUiPermissions): boolean {
  return (
    (pending.network !== undefined && pending.network.length > 0) ||
    pending.clipboard === true ||
    pending.downloads === true ||
    pending.media === true ||
    pending.openExternal === true ||
    (pending.kimi !== undefined && pending.kimi.length > 0)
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
    clipboard: left.clipboard === true || right.clipboard === true,
    downloads: left.downloads === true || right.downloads === true,
    media: left.media === true || right.media === true,
    openExternal: left.openExternal === true || right.openExternal === true,
    kimi: [...(left.kimi ?? []), ...(right.kimi ?? [])],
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
  const grantedKimi = new Set(granted.kimi ?? []);

  const network = disabled.has('network')
    ? []
    : (declared.network ?? []).filter(
        (origin) => grantedNetwork.has(origin) && !disabled.has(`network:${origin}`),
      );
  const kimi = (declared.kimi ?? []).filter(
    (perm) => grantedKimi.has(perm) && !disabled.has(perm),
  );

  return normalizeUiPermissions({
    network,
    clipboard: declared.clipboard === true && granted.clipboard === true && !disabled.has('clipboard'),
    downloads: declared.downloads === true && granted.downloads === true && !disabled.has('downloads'),
    media: declared.media === true && granted.media === true && !disabled.has('media'),
    openExternal:
      declared.openExternal === true &&
      granted.openExternal === true &&
      !disabled.has('openExternal'),
    kimi,
  });
}

export function buildPluginAssetCsp(effectivePermissions?: PluginUiPermissions): string {
  const normalized = normalizeUiPermissions(effectivePermissions);
  const origins = normalized.network ?? [];
  const connectSources: string[] = [];
  for (const origin of origins) {
    if (!connectSources.includes(origin)) connectSources.push(origin);
    const wsEquiv = toWebSocketOrigin(origin);
    if (wsEquiv !== undefined && !connectSources.includes(wsEquiv)) {
      connectSources.push(wsEquiv);
    }
  }

  const imgExtra = origins.length > 0 ? ` ${origins.join(' ')}` : '';
  const connectExtra = connectSources.length > 0 ? ` ${connectSources.join(' ')}` : '';
  const frameExtra = origins.length > 0 ? ` ${origins.join(' ')}` : '';

  return [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${imgExtra}`,
    "font-src 'self' data:",
    `connect-src 'self'${connectExtra}`,
    `frame-src 'self'${frameExtra}`,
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

export function isPluginNetworkFetchUrlAllowed(
  targetUrl: string,
  effectivePermissions?: PluginUiPermissions,
): boolean {
  let url: URL;
  try {
    url = new URL(targetUrl);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  if (url.username !== '' || url.password !== '') return false;
  const origins = normalizeUiPermissions(effectivePermissions).network ?? [];
  if (origins.length === 0) return false;
  const targetOrigin = url.origin.toLowerCase();
  const targetHost = url.hostname.toLowerCase();
  const targetPort = url.port || (url.protocol === 'https:' ? '443' : '80');
  for (const allowed of origins) {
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
