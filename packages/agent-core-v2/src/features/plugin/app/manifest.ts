import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

import { withoutByteOrderMark } from '#/_base/text/encoding';
import { HookDefSchema, type HookDefConfig } from '#/features/externalHooks/hookConfig';
import { McpServerConfigSchema, type McpServerConfig } from '#/mcpCore/config-schema';

import {
  PLUGIN_NAME_REGEX,
  type PluginBackendConfig,
  type PluginCommandEntry,
  type PluginDiagnostic,
  type PluginDiagnosticSeverity,
  type PluginInterface,
  type PluginInterfaceOverride,
  type PluginLocaleEntry,
  type PluginManifest,
  type PluginManifestKind,
  type PluginUiLocaleOverrides,
  type PluginUiSettingLocaleOverride,
} from './types';
import {
  CURRENT_PLUGIN_API_VERSION,
  isCredentialFreeHttpUrl,
  isKnownPluginActivationEvent,
  normalizeUiPermissions,
  PluginApiVersionSchema,
  PluginContributedMarketplaceSchema,
  PluginContributedModeSchema,
  PluginContributedPageSchema,
  PluginContributedPanelSchema,
  PluginContributedSessionCardSchema,
  PluginMainEntrySchema,
  PluginPermissionsSchema,
  PluginSelectionActionInputSchema,
  PluginTrustLevelSchema,
  PluginUiSettingsArraySchema,
  type PluginContributedMarketplace,
  type PluginContributedMode,
  type PluginContributedPage,
  type PluginContributedPanel,
  type PluginContributedSelectionAction,
  type PluginContributedSessionCard,
  type PluginSelectionActionInput,
  type PluginTrustLevel,
  type PluginUiManifest,
  type PluginUiPermissions,
  type PluginUiSetting,
} from './uiContract';

export const KIMI_PLUGIN_ROOT_PATH = 'kimi.plugin.json';
export const KIMI_PLUGIN_DIR_PATH = '.kimi-plugin/plugin.json';

export const PLUGIN_SYSTEM_PROMPT_MAX_BYTES = 32 * 1024;
export const PLUGIN_ICON_MAX_BYTES = 256 * 1024;

const PLUGIN_ICON_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
};

const SAFE_INLINE_DATA_IMAGE_ICON_RE =
  /^data:image\/(?:svg\+xml|png|jpeg|jpg|gif|webp|avif|x-icon|vnd\.microsoft\.icon);(?:base64,[A-Za-z0-9+/=]+|utf8,.+)$/;

const BUILTIN_ICON_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

const relativePathListSchema = z.union([z.string(), z.array(z.string())]);

const BACKEND_JS_EXT_RE = /\.(?:[mc]?js)$/i;

export const PluginBackendEntrySchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    (val) =>
      !path.isAbsolute(val) &&
      !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(val) &&
      !val.includes('\0') &&
      !val.split(/[\\/]+/).includes('..') &&
      BACKEND_JS_EXT_RE.test(val),
    {
      error:
        '"backend" entry must be a relative .js, .mjs, or .cjs path inside the plugin root without ".."',
    },
  );

export const PluginBackendFieldSchema = z.union([
  PluginBackendEntrySchema,
  z.object({
    entry: PluginBackendEntrySchema,
    env: z.record(z.string().min(1), z.string()).optional(),
  }),
]);

const PluginManifestFileBaseSchema = z.object({
  id: z.string().trim().min(1).regex(PLUGIN_NAME_REGEX).optional(),
  name: z.string().optional(),
  displayName: z.string().trim().min(1).optional(),
  icon: z.string().trim().min(1).optional(),
  version: z.string().optional(),
  apiVersion: PluginApiVersionSchema.optional(),
  description: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  author: z
    .union([z.string(), z.object({ name: z.string().optional(), email: z.string().optional() })])
    .optional(),
  homepage: z.string().optional(),
  license: z.string().optional(),
  main: PluginMainEntrySchema.optional(),
  backend: PluginBackendFieldSchema.optional(),
  trustLevel: PluginTrustLevelSchema.optional(),
  activationEvents: z.array(z.string().trim().min(1)).optional(),
  pages: z.array(PluginContributedPageSchema).optional(),
  panels: z.array(PluginContributedPanelSchema).optional(),
  sessionCards: z.array(PluginContributedSessionCardSchema).optional(),
  selectionActions: z.array(PluginSelectionActionInputSchema).max(4).optional(),
  marketplaces: z.array(PluginContributedMarketplaceSchema).optional(),
  modes: z.array(PluginContributedModeSchema).optional(),
  settings: PluginUiSettingsArraySchema.optional(),
  permissions: PluginPermissionsSchema.optional(),
  skills: relativePathListSchema.optional(),
  rootSkillFallback: z.boolean().optional(),
  agents: relativePathListSchema.optional(),
  sessionStart: z.object({ skill: z.string().trim().min(1) }).optional(),
  mcpServers: z.record(z.string().trim().min(1), McpServerConfigSchema).optional(),
  hooks: z.array(HookDefSchema).optional(),
  commands: relativePathListSchema.optional(),
  locales: z.string().optional(),
  interface: z
    .object({
      locales: z.string().optional(),
      iconUrl: z.string().trim().min(1).optional(),
    })
    .optional(),
  skillInstructions: z.string().optional(),
  systemPrompt: z.string().optional(),
  systemPromptPath: z.string().optional(),
});

export const PluginManifestFileSchema = PluginManifestFileBaseSchema.superRefine((val, ctx) => {
  if (val.id !== undefined) return;
  const legacyId = val.name?.trim() ?? '';
  if (legacyId.length === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['name'],
      message: '"name" is required',
    });
    return;
  }
  if (!PLUGIN_NAME_REGEX.test(legacyId)) {
    ctx.addIssue({
      code: 'custom',
      path: ['name'],
      message: `"name" must match ${PLUGIN_NAME_REGEX} (got "${legacyId}")`,
    });
  }
});

export type PluginManifestFile = z.infer<typeof PluginManifestFileSchema>;

const UNSUPPORTED_RUNTIME_FIELDS = [
  'tools',
  'apps',
  'inject',
  'configFile',
  'config_file',
  'bootstrap',
] as const;

const TOP_LEVEL_UI_KEYS = [
  'main',
  'apiVersion',
  'activationEvents',
  'pages',
  'panels',
  'sessionCards',
  'selectionActions',
  'marketplaces',
  'modes',
  'settings',
  'permissions',
] as const;

export interface ParsedManifestResult {
  readonly manifest?: PluginManifest;
  readonly interfaceLocales?: Readonly<Record<string, PluginLocaleEntry>>;
  readonly manifestKind?: PluginManifestKind;
  readonly manifestPath?: string;
  readonly shadowedManifestPath?: string;
  readonly diagnostics: readonly PluginDiagnostic[];
}

export function computePluginTrustLevel(
  mcpServers: Readonly<Record<string, McpServerConfig>> | undefined,
  hooks: readonly HookDefConfig[] | undefined,
  backend?: PluginBackendConfig,
  declaredTrustLevel?: PluginTrustLevel,
): PluginTrustLevel {
  if (declaredTrustLevel === 'local-process') {
    return 'local-process';
  }
  if (backend !== undefined) {
    return 'local-process';
  }
  if (hooks !== undefined && hooks.length > 0) {
    return 'local-process';
  }
  if (mcpServers !== undefined) {
    for (const config of Object.values(mcpServers)) {
      if (config.transport !== 'http' && config.transport !== 'sse') {
        return 'local-process';
      }
    }
  }
  return 'sandbox';
}

export async function parseManifest(pluginRoot: string): Promise<ParsedManifestResult> {
  const rootJsonPath = path.join(pluginRoot, KIMI_PLUGIN_ROOT_PATH);
  const dirJsonPath = path.join(pluginRoot, KIMI_PLUGIN_DIR_PATH);
  const rootJsonExists = await isFile(rootJsonPath);
  const dirJsonExists = await isFile(dirJsonPath);

  if (!rootJsonExists && !dirJsonExists) {
    return {
      diagnostics: [
        {
          severity: 'error',
          message: `No manifest at ${KIMI_PLUGIN_ROOT_PATH} or ${KIMI_PLUGIN_DIR_PATH}`,
        },
      ],
    };
  }

  const manifestPath = rootJsonExists ? rootJsonPath : dirJsonPath;
  const manifestKind: PluginManifestKind = rootJsonExists ? 'kimi-plugin-root' : 'kimi-plugin-dir';
  const shadowedManifestPath = rootJsonExists && dirJsonExists ? dirJsonPath : undefined;

  let raw: unknown;
  try {
    raw = JSON.parse(withoutByteOrderMark(await readFile(manifestPath, 'utf8')));
  } catch (error) {
    return {
      manifestKind,
      manifestPath,
      shadowedManifestPath,
      diagnostics: [
        {
          severity: 'error',
          message: `Failed to parse ${path.relative(pluginRoot, manifestPath)}: ${(error as Error).message}`,
        },
      ],
    };
  }

  if (!isObject(raw)) {
    return {
      manifestKind,
      manifestPath,
      shadowedManifestPath,
      diagnostics: [{ severity: 'error', message: 'manifest must be a JSON object' }],
    };
  }

  const diagnostics: PluginDiagnostic[] = [];
  const hasExplicitId = raw['id'] !== undefined;
  let id: string;
  let name: string;

  if (hasExplicitId) {
    id = typeof raw['id'] === 'string' ? raw['id'].trim() : '';
    if (id.length === 0) {
      diagnostics.push({ severity: 'error', message: '"id" is required' });
      return { manifestKind, manifestPath, shadowedManifestPath, diagnostics };
    }
    if (!PLUGIN_NAME_REGEX.test(id)) {
      diagnostics.push({
        severity: 'error',
        message: `"id" must match ${PLUGIN_NAME_REGEX} (got "${id}")`,
      });
      return { manifestKind, manifestPath, shadowedManifestPath, diagnostics };
    }
    name = stringField(raw, 'name') ?? stringField(raw, 'displayName') ?? id;
  } else {
    name = typeof raw['name'] === 'string' ? raw['name'].trim() : '';
    if (name.length === 0) {
      diagnostics.push({ severity: 'error', message: '"name" is required' });
      return { manifestKind, manifestPath, shadowedManifestPath, diagnostics };
    }
    if (!PLUGIN_NAME_REGEX.test(name)) {
      diagnostics.push({
        severity: 'error',
        message: `"name" must match ${PLUGIN_NAME_REGEX} (got "${name}")`,
      });
      return { manifestKind, manifestPath, shadowedManifestPath, diagnostics };
    }
    id = name;
  }

  const apiVersion = readApiVersionField(raw['apiVersion'], diagnostics);

  let skills = await resolveDirListField(pluginRoot, 'skills', raw['skills'], diagnostics);
  let rootSkillFallback: boolean | undefined;
  if (raw['skills'] === undefined) {
    const rootSkillMd = path.join(pluginRoot, 'SKILL.md');
    if (await isFile(rootSkillMd)) {
      skills = [pluginRoot];
      rootSkillFallback = true;
    }
  }

  let agents = await resolveDirListField(pluginRoot, 'agents', raw['agents'], diagnostics);
  if (raw['agents'] === undefined) {
    const agentsDir = path.join(pluginRoot, 'agents');
    if (await isDir(agentsDir)) {
      agents = [agentsDir];
    }
  }

  const skillInstructions =
    typeof raw['skillInstructions'] === 'string' ? raw['skillInstructions'] : undefined;

  const systemPrompt = await readSystemPrompt(pluginRoot, raw, diagnostics);

  recordUnsupportedRuntimeFields(raw, diagnostics);

  const mcpServers = await readMcpServers(pluginRoot, raw['mcpServers'], diagnostics);
  const backend = await readBackendField(pluginRoot, raw['backend'], diagnostics);
  const hooks = readHooks(raw['hooks'], diagnostics);
  const commands = await readCommands(pluginRoot, raw['commands'], diagnostics);
  let declaredTrustLevel: PluginTrustLevel | undefined;
  if (raw['trustLevel'] !== undefined) {
    const parsedTrust = PluginTrustLevelSchema.safeParse(raw['trustLevel']);
    if (parsedTrust.success) {
      declaredTrustLevel = parsedTrust.data;
    } else {
      diagnostics.push({
        severity: 'error',
        message: `"trustLevel" must be "sandbox" or "local-process"`,
      });
    }
  }
  const trustLevel =
    raw['backend'] !== undefined && backend === undefined
      ? 'local-process'
      : computePluginTrustLevel(mcpServers, hooks, backend, declaredTrustLevel);
  const baseInterface = readInterface(raw['interface']);
  const displayName = hasExplicitId
    ? (stringField(raw, 'displayName') ??
        stringField(raw, 'name') ??
        baseInterface?.displayName ??
        id)
    : stringField(raw, 'displayName');
  const topLevelIcon = await readIconField(pluginRoot, raw['icon'], diagnostics, 'icon', {
    allowHttpUrl: true,
  });
  const rawInterface = isObject(raw['interface']) ? raw['interface'] : undefined;
  const interfaceIconUrl =
    rawInterface?.['iconUrl'] !== undefined
      ? await readIconField(
          pluginRoot,
          rawInterface['iconUrl'],
          diagnostics,
          'interface.iconUrl',
          { allowHttpUrl: true },
        )
      : undefined;
  const icon = topLevelIcon ?? interfaceIconUrl;
  const inlineSelectionActionLocales: Record<string, Record<string, string>> = {};
  const parsedModes = await readModesField(pluginRoot, raw['modes'], diagnostics, commands);
  const ui = await readExtensionManifest({
    pluginRoot,
    raw,
    apiVersion,
    displayName,
    icon,
    trustLevel,
    uiModes: parsedModes.ok ? parsedModes.uiModes : undefined,
    modesInvalid: !parsedModes.ok,
    diagnostics,
    inlineSelectionActionLocales,
  });
  const mergedInterface =
    displayName !== undefined || interfaceIconUrl !== undefined
      ? {
          ...baseInterface,
          ...(displayName !== undefined
            ? { displayName: displayName ?? baseInterface?.displayName }
            : {}),
          ...(interfaceIconUrl !== undefined ? { iconUrl: interfaceIconUrl } : {}),
        }
      : baseInterface;

  const manifest: PluginManifest = {
    id,
    name,
    displayName,
    icon,
    apiVersion,
    version: stringField(raw, 'version'),
    description: stringField(raw, 'description'),
    keywords: stringArrayField(raw, 'keywords'),
    homepage: stringField(raw, 'homepage'),
    license: stringField(raw, 'license'),
    author: readAuthor(raw['author']),
    skills,
    rootSkillFallback,
    agents,
    sessionStart: readSessionStart(raw['sessionStart'], diagnostics),
    mcpServers,
    ...(backend !== undefined ? { backend } : {}),
    hooks,
    commands,
    interface: mergedInterface,
    skillInstructions,
    systemPrompt,
    main: ui?.main,
    activationEvents: ui?.activationEvents,
    pages: ui?.pages,
    panels: ui?.panels,
    sessionCards: ui?.sessionCards,
    selectionActions: ui?.selectionActions,
    ...(parsedModes.ok && parsedModes.resolvedModes !== undefined
      ? { modes: parsedModes.resolvedModes }
      : {}),
    settings: ui?.settings,
    permissions: ui?.permissions,
    trustLevel,
    ui,
  };

  const localesRef = readLocalesField(raw, manifest, diagnostics);
  const fileLocales = await readInterfaceLocales(
    pluginRoot,
    localesRef,
    diagnostics,
    manifest.ui !== undefined || manifest.modes !== undefined || localesRef?.field === 'locales',
  );
  const interfaceLocales =
    ui !== undefined
      ? mergeInlineSelectionActionLocales(fileLocales, inlineSelectionActionLocales)
      : fileLocales;
  return { manifest, interfaceLocales, manifestKind, manifestPath, shadowedManifestPath, diagnostics };
}

function readApiVersionField(
  rawApiVersion: unknown,
  diagnostics: PluginDiagnostic[],
): number | undefined {
  if (rawApiVersion === undefined) return undefined;
  if (
    typeof rawApiVersion !== 'number' ||
    !Number.isInteger(rawApiVersion) ||
    rawApiVersion < 1
  ) {
    diagnostics.push({
      severity: 'error',
      message: `"apiVersion" must be a positive integer (got ${JSON.stringify(rawApiVersion)})`,
    });
    return undefined;
  }
  if (rawApiVersion > CURRENT_PLUGIN_API_VERSION) {
    diagnostics.push({
      severity: 'warn',
      message: `Plugin requires apiVersion ${rawApiVersion}, which is newer than this Kimi Code client (supports apiVersion ${CURRENT_PLUGIN_API_VERSION}); upgrade Kimi Code to activate this plugin`,
    });
  }
  return rawApiVersion;
}

function recordUnsupportedRuntimeFields(
  raw: Record<string, unknown>,
  diagnostics: PluginDiagnostic[],
): void {
  for (const field of UNSUPPORTED_RUNTIME_FIELDS) {
    if (raw[field] === undefined) continue;
    diagnostics.push({
      severity: 'info',
      message: `"${field}" is present but not supported by Kimi plugins`,
    });
  }
}

function isBareRelativeIconPath(value: string): boolean {
  if (
    value.startsWith('./') ||
    value.startsWith('../') ||
    value.startsWith('..\\') ||
    value.startsWith('data:') ||
    path.isAbsolute(value) ||
    /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)
  ) {
    return false;
  }
  return PLUGIN_ICON_MIME_BY_EXT[path.extname(value).toLowerCase()] !== undefined;
}

async function readIconField(
  pluginRoot: string,
  rawIcon: unknown,
  diagnostics: PluginDiagnostic[],
  field = 'icon',
  options?: { readonly allowHttpUrl?: boolean },
): Promise<string | undefined> {
  if (rawIcon === undefined) return undefined;
  if (typeof rawIcon !== 'string' || rawIcon.trim().length === 0) {
    diagnostics.push({ severity: 'warn', message: `"${field}" must be a non-empty string` });
    return undefined;
  }
  const trimmed = rawIcon.trim();
  const localRelative = trimmed.startsWith('./')
    ? trimmed
    : isBareRelativeIconPath(trimmed)
      ? `./${trimmed}`
      : undefined;
  if (localRelative !== undefined) {
    if (/[\0?#]/.test(trimmed)) {
      diagnostics.push({
        severity: 'warn',
        message: `"${field}" relative path must not contain query, hash, or null characters (${trimmed})`,
      });
      return undefined;
    }
    const requestedExt = path.extname(localRelative).toLowerCase();
    if (PLUGIN_ICON_MIME_BY_EXT[requestedExt] === undefined) {
      diagnostics.push({
        severity: 'warn',
        message: `"${field}" has unsupported image extension (${trimmed})`,
      });
      return undefined;
    }
    const verified = await resolveVerifiedPluginFile({
      pluginRoot,
      field,
      relativePath: localRelative,
      displayValue: trimmed,
      diagnostics,
    });
    if (verified === undefined) return undefined;
    const { targetReal, fileStat } = verified;
    const resolvedExt = path.extname(targetReal).toLowerCase();
    const mime = PLUGIN_ICON_MIME_BY_EXT[resolvedExt];
    if (mime === undefined) {
      diagnostics.push({
        severity: 'warn',
        message: `"${field}" target has unsupported image extension (${trimmed})`,
      });
      return undefined;
    }
    if (fileStat.size > PLUGIN_ICON_MAX_BYTES) {
      diagnostics.push({
        severity: 'warn',
        message: `"${field}" is ${fileStat.size} bytes, exceeding the ${PLUGIN_ICON_MAX_BYTES / 1024} KB limit (${trimmed})`,
      });
      return undefined;
    }
    let bytes: Buffer;
    try {
      bytes = await readFile(targetReal);
    } catch (error) {
      diagnostics.push({
        severity: 'warn',
        message: `Failed to read "${field}" (${trimmed}): ${(error as Error).message}`,
      });
      return undefined;
    }
    if (bytes.byteLength > PLUGIN_ICON_MAX_BYTES) {
      diagnostics.push({
        severity: 'warn',
        message: `"${field}" is ${bytes.byteLength} bytes, exceeding the ${PLUGIN_ICON_MAX_BYTES / 1024} KB limit (${trimmed})`,
      });
      return undefined;
    }
    return `data:${mime};base64,${bytes.toString('base64')}`;
  }
  if (trimmed.startsWith('data:')) {
    const byteLength = Buffer.byteLength(trimmed, 'utf8');
    if (trimmed.length > PLUGIN_ICON_MAX_BYTES || byteLength > PLUGIN_ICON_MAX_BYTES) {
      diagnostics.push({
        severity: 'warn',
        message: `"${field}" data URI exceeds the ${PLUGIN_ICON_MAX_BYTES / 1024} KB limit`,
      });
      return undefined;
    }
    if (!SAFE_INLINE_DATA_IMAGE_ICON_RE.test(trimmed)) {
      diagnostics.push({
        severity: 'warn',
        message: `"${field}" data URI must be a safe data:image/*;base64,... or data:image/*;utf8,... URI`,
      });
      return undefined;
    }
    return trimmed;
  }
  if (options?.allowHttpUrl === true && /^https?:\/\//i.test(trimmed)) {
    if (!isCredentialFreeHttpUrl(trimmed)) {
      diagnostics.push({
        severity: 'warn',
        message: `"${field}" HTTP(S) icon URL must be valid and must not contain credentials (${trimmed})`,
      });
      return undefined;
    }
    return trimmed;
  }
  if (trimmed.startsWith('../') || trimmed.startsWith('..\\') || path.isAbsolute(trimmed)) {
    diagnostics.push({
      severity: 'warn',
      message: `"${field}" path resolves outside the plugin (${trimmed})`,
    });
    return undefined;
  }
  if (!BUILTIN_ICON_NAME_RE.test(trimmed)) {
    diagnostics.push({
      severity: 'warn',
      message: `"${field}" must be an icon name, "./" relative image file path, or safe data:image/* URI (got "${trimmed}")`,
    });
    return undefined;
  }
  return trimmed;
}

async function resolveEntryModulePath(
  pluginRoot: string,
  field: string,
  rawEntry: string,
  diagnostics: PluginDiagnostic[],
): Promise<{ readonly main: string; readonly entryPath: string } | undefined> {
  const trimmed = rawEntry.trim();
  if (!trimmed.startsWith('./')) {
    diagnostics.push({
      severity: 'error',
      message: `"${field}" path must start with "./" (got "${trimmed}")`,
    });
    return undefined;
  }
  const resolved = await resolvePluginPathField({
    pluginRoot,
    field,
    value: trimmed,
    diagnostics,
    severity: 'error',
  });
  if (resolved === undefined) return undefined;
  if (!/\.(?:m?js)$/i.test(trimmed) || !/\.(?:m?js)$/i.test(resolved)) {
    diagnostics.push({
      severity: 'error',
      message: `"${field}" must be a .js or .mjs file (${trimmed})`,
    });
    return undefined;
  }
  if (!(await isFile(resolved))) {
    diagnostics.push({
      severity: 'error',
      message: `"${field}" is not a file (${trimmed})`,
    });
    return undefined;
  }
  const rootReal = await realpath(pluginRoot).catch(() => pluginRoot);
  const entryPath = path.relative(rootReal, resolved).split(path.sep).join('/');
  return { main: `./${entryPath}`, entryPath };
}

function parseTopLevelField<T>(
  raw: Record<string, unknown>,
  field: string,
  schema: z.ZodType<T>,
  diagnostics: PluginDiagnostic[],
): { readonly ok: true; readonly value: T | undefined } | { readonly ok: false } {
  const candidate = raw[field];
  if (candidate === undefined) {
    return { ok: true, value: undefined };
  }
  const parsed = schema.safeParse(candidate);
  if (!parsed.success) {
    diagnostics.push({
      severity: 'error',
      message: `Invalid "${field}": ${parsed.error.issues.map((i) => `${i.path.join('.') || field}: ${i.message}`).join('; ')}`,
    });
    return { ok: false };
  }
  return { ok: true, value: parsed.data };
}

function validateUniqueIds(
  field: string,
  items: readonly { readonly id: string }[] | undefined,
  diagnostics: PluginDiagnostic[],
): boolean {
  if (items === undefined) return true;
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) {
      diagnostics.push({
        severity: 'error',
        message: `Duplicate "${field}" id "${item.id}"`,
      });
      return false;
    }
    seen.add(item.id);
  }
  return true;
}

async function readModeSystemReminder(
  pluginRoot: string,
  rawReminder: string | undefined,
  field: string,
  diagnostics: PluginDiagnostic[],
): Promise<{ readonly ok: true; readonly value: string | undefined } | { readonly ok: false }> {
  const trimmed = rawReminder?.trim() ?? '';
  if (!trimmed) return { ok: true, value: undefined };
  if (
    trimmed === '..' ||
    trimmed.startsWith('../') ||
    trimmed.startsWith('..\\') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    /^[A-Za-z]:[\\/]/.test(trimmed) ||
    path.isAbsolute(trimmed)
  ) {
    diagnostics.push({
      severity: 'error',
      message: `"${field}" path resolves outside the plugin (${trimmed})`,
    });
    return { ok: false };
  }
  const isExplicitRelativePath = trimmed.startsWith('./') || trimmed.startsWith('.\\');
  if (!isExplicitRelativePath) {
    if (Buffer.byteLength(trimmed, 'utf8') > PLUGIN_SYSTEM_PROMPT_MAX_BYTES) {
      diagnostics.push({ severity: 'error', message: `"${field}" exceeds ${PLUGIN_SYSTEM_PROMPT_MAX_BYTES / 1024} KB limit` });
      return { ok: false };
    }
    return { ok: true, value: trimmed };
  }
  const relativePath = trimmed.startsWith('.\\') ? `./${trimmed.slice(2)}` : trimmed;
  const verified = await resolveVerifiedPluginFile({
    pluginRoot, field, relativePath, displayValue: trimmed, diagnostics, severity: 'error',
  });
  if (!verified) return { ok: false };
  if (!/\.(?:md|txt)$/i.test(verified.targetReal)) {
    diagnostics.push({ severity: 'error', message: `"${field}" must resolve to a .md or .txt file (${trimmed})` });
    return { ok: false };
  }
  if (verified.fileStat.size > PLUGIN_SYSTEM_PROMPT_MAX_BYTES) {
    diagnostics.push({ severity: 'error', message: `"${field}" exceeds ${PLUGIN_SYSTEM_PROMPT_MAX_BYTES / 1024} KB limit (${trimmed})` });
    return { ok: false };
  }
  const content = withoutByteOrderMark(await readFile(verified.targetReal, 'utf8')).trim();
  return { ok: true, value: content || undefined };
}

async function readModesField(
  pluginRoot: string,
  rawModes: unknown,
  diagnostics: PluginDiagnostic[],
  commands?: readonly PluginCommandEntry[],
): Promise<{ readonly ok: true; readonly resolvedModes?: readonly PluginContributedMode[]; readonly uiModes?: readonly PluginContributedMode[] } | { readonly ok: false }> {
  if (rawModes === undefined) return { ok: true };
  const parsed = z.array(PluginContributedModeSchema).safeParse(rawModes);
  if (!parsed.success) {
    diagnostics.push({ severity: 'error', message: `Invalid "modes": ${parsed.error.issues.map((i) => `${i.path.join('.') || 'modes'}: ${i.message}`).join('; ')}` });
    return { ok: false };
  }
  if (!validateUniqueIds('modes', parsed.data, diagnostics)) return { ok: false };
  const commandNames = new Set((commands ?? []).map((cmd) => cmd.name.toLowerCase()));
  const seenSlash = new Set<string>();
  const resolvedModes: PluginContributedMode[] = [];
  const uiModes: PluginContributedMode[] = [];
  for (const [i, mode] of parsed.data.entries()) {
    if (mode.slashCommand !== undefined) {
      const lower = mode.slashCommand.toLowerCase();
      if (seenSlash.has(lower)) {
        diagnostics.push({ severity: 'error', message: `Duplicate "modes" slashCommand "${mode.slashCommand}"` });
        return { ok: false };
      }
      if (commandNames.has(lower)) {
        diagnostics.push({
          severity: 'error',
          message: `Mode "${mode.id}" slashCommand "${mode.slashCommand}" collides with declared plugin command "${mode.slashCommand}"`,
        });
        return { ok: false };
      }
      seenSlash.add(lower);
    }
    const icon = mode.icon !== undefined ? await readIconField(pluginRoot, mode.icon, diagnostics, `modes[${i}].icon`) : undefined;
    const reminder = await readModeSystemReminder(pluginRoot, mode.systemReminder, `modes[${i}].systemReminder`, diagnostics);
    if (!reminder.ok) return { ok: false };
    const base: PluginContributedMode = {
      id: mode.id,
      title: mode.title,
      ...(mode.description !== undefined ? { description: mode.description } : {}),
      ...(icon !== undefined ? { icon } : {}),
      ...(mode.slashCommand !== undefined ? { slashCommand: mode.slashCommand } : {}),
      ...(mode.tools !== undefined ? { tools: [...new Set(mode.tools)] } : {}),
    };
    uiModes.push(base);
    resolvedModes.push({ ...base, ...(reminder.value !== undefined ? { systemReminder: reminder.value } : {}) });
  }
  return { ok: true, ...(resolvedModes.length > 0 ? { resolvedModes, uiModes } : {}) };
}

async function readExtensionManifest(input: {
  readonly pluginRoot: string;
  readonly raw: Record<string, unknown>;
  readonly apiVersion?: number;
  readonly displayName?: string;
  readonly icon?: string;
  readonly trustLevel: PluginTrustLevel;
  readonly uiModes?: readonly PluginContributedMode[];
  readonly modesInvalid?: boolean;
  readonly diagnostics: PluginDiagnostic[];
  readonly inlineSelectionActionLocales?: Record<string, Record<string, string>>;
}): Promise<PluginUiManifest | undefined> {
  const { pluginRoot, raw, diagnostics } = input;
  if (input.modesInvalid) return undefined;
  const hasTopLevelExtension = TOP_LEVEL_UI_KEYS.some((key) => raw[key] !== undefined);
  if (!hasTopLevelExtension) {
    return undefined;
  }

  const errorCountBefore = diagnostics.filter((d) => d.severity === 'error').length;

  let entryResolved: { readonly main: string; readonly entryPath: string } | undefined;
  if (raw['main'] !== undefined) {
    if (typeof raw['main'] !== 'string' || raw['main'].trim().length === 0) {
      diagnostics.push({ severity: 'error', message: '"main" must be a non-empty string' });
      return undefined;
    }
    entryResolved = await resolveEntryModulePath(pluginRoot, 'main', raw['main'], diagnostics);
    if (entryResolved === undefined) return undefined;
  }

  let activationEvents: readonly string[] | undefined;
  if (raw['activationEvents'] !== undefined) {
    const parsedEvents = z.array(z.string().trim().min(1)).safeParse(raw['activationEvents']);
    if (!parsedEvents.success) {
      diagnostics.push({
        severity: 'error',
        message: `Invalid "activationEvents": ${parsedEvents.error.issues.map((i) => `${i.path.join('.') || 'activationEvents'}: ${i.message}`).join('; ')}`,
      });
      return undefined;
    }
    const knownEvents = [
      ...new Set(parsedEvents.data.filter((item) => isKnownPluginActivationEvent(item))),
    ];
    if (knownEvents.length > 0) {
      activationEvents = knownEvents;
    }
  }

  const pagesRes = parseTopLevelField<readonly PluginContributedPage[]>(
    raw,
    'pages',
    z.array(PluginContributedPageSchema),
    diagnostics,
  );
  if (!pagesRes.ok || !validateUniqueIds('pages', pagesRes.value, diagnostics)) {
    return undefined;
  }

  const panelsRes = parseTopLevelField<readonly PluginContributedPanel[]>(
    raw,
    'panels',
    z.array(PluginContributedPanelSchema),
    diagnostics,
  );
  if (!panelsRes.ok || !validateUniqueIds('panels', panelsRes.value, diagnostics)) {
    return undefined;
  }

  const cardsRes = parseTopLevelField<readonly PluginContributedSessionCard[]>(
    raw,
    'sessionCards',
    z.array(PluginContributedSessionCardSchema),
    diagnostics,
  );
  if (!cardsRes.ok || !validateUniqueIds('sessionCards', cardsRes.value, diagnostics)) {
    return undefined;
  }

  const selectionActionsRes = parseTopLevelField<readonly PluginSelectionActionInput[]>(raw, 'selectionActions', z.array(PluginSelectionActionInputSchema).max(4), diagnostics);
  if (!selectionActionsRes.ok || !validateUniqueIds('selectionActions', selectionActionsRes.value, diagnostics)) return undefined;
  if ((selectionActionsRes.value?.length ?? 0) > 0 && entryResolved === undefined) {
    diagnostics.push({ severity: 'error', message: '"selectionActions" requires "main"' });
    return undefined;
  }

  const marketplacesRes = parseTopLevelField<readonly PluginContributedMarketplace[]>(
    raw,
    'marketplaces',
    z.array(PluginContributedMarketplaceSchema),
    diagnostics,
  );
  if (!marketplacesRes.ok || !validateUniqueIds('marketplaces', marketplacesRes.value, diagnostics)) {
    return undefined;
  }
  if (marketplacesRes.value !== undefined && entryResolved === undefined) {
    for (const marketplace of marketplacesRes.value) {
      if (marketplace.page === undefined) continue;
      const matchedPage = pagesRes.value?.find((page) => page.id === marketplace.page);
      if (matchedPage === undefined || matchedPage.url === undefined) {
        diagnostics.push({
          severity: 'error',
          message: `Marketplace "${marketplace.id}" references page "${marketplace.page}", which requires either "main" or a matching entry in "pages" with a "url"`,
        });
        return undefined;
      }
    }
  }

  const settingsRes = parseTopLevelField<readonly PluginUiSetting[]>(
    raw,
    'settings',
    PluginUiSettingsArraySchema,
    diagnostics,
  );
  if (!settingsRes.ok) {
    return undefined;
  }

  let permissions: PluginUiPermissions | undefined;
  if (raw['permissions'] !== undefined) {
    const parsedPerm = PluginPermissionsSchema.safeParse(raw['permissions']);
    if (!parsedPerm.success) {
      diagnostics.push({
        severity: 'error',
        message: `Invalid "permissions": ${parsedPerm.error.issues.map((i) => `${i.path.join('.') || 'permissions'}: ${i.message}`).join('; ')}`,
      });
      return undefined;
    }
    permissions = normalizeUiPermissions(parsedPerm.data);
  }

  if (diagnostics.filter((d) => d.severity === 'error').length > errorCountBefore) {
    return undefined;
  }

  let normalizedPages: PluginContributedPage[] | undefined;
  if (pagesRes.value !== undefined) {
    normalizedPages = [];
    for (const [index, page] of pagesRes.value.entries()) {
      const resolvedIcon =
        page.icon !== undefined
          ? await readIconField(pluginRoot, page.icon, diagnostics, `pages[${index}].icon`)
          : undefined;
      const { icon: _rawPageIcon, ...rest } = page;
      normalizedPages.push({
        ...rest,
        ...(resolvedIcon !== undefined ? { icon: resolvedIcon } : {}),
      });
    }
  }

  let normalizedPanels: PluginContributedPanel[] | undefined;
  if (panelsRes.value !== undefined) {
    normalizedPanels = [];
    for (const [index, panel] of panelsRes.value.entries()) {
      const resolvedIcon =
        panel.icon !== undefined
          ? await readIconField(pluginRoot, panel.icon, diagnostics, `panels[${index}].icon`)
          : undefined;
      const { icon: _rawPanelIcon, ...rest } = panel;
      normalizedPanels.push({
        ...rest,
        ...(resolvedIcon !== undefined ? { icon: resolvedIcon } : {}),
      });
    }
  }

  let normalizedSelectionActions: PluginContributedSelectionAction[] | undefined;
  if (selectionActionsRes.value !== undefined) {
    normalizedSelectionActions = [];
    for (const [index, action] of selectionActionsRes.value.entries()) {
      const effectiveIcon =
        action.icon !== undefined
          ? await readSelectionActionIcon(pluginRoot, action.icon, diagnostics, `selectionActions[${index}].icon`)
          : (input.icon ?? 'plugin');
      if (effectiveIcon === undefined) return undefined;
      if (typeof action.title !== 'string' && input.inlineSelectionActionLocales !== undefined) {
        for (const [loc, val] of Object.entries(action.title)) (input.inlineSelectionActionLocales[loc] ??= {})[action.id] = val;
      }
      const title =
        typeof action.title === 'string'
          ? action.title
          : (action.title['en'] ?? action.title['en-US'] ?? action.title['zh-CN'] ?? Object.values(action.title)[0] ?? action.id);
      normalizedSelectionActions.push({ id: action.id, title, icon: effectiveIcon });
    }
  }

  return {
    ...(input.apiVersion !== undefined ? { apiVersion: input.apiVersion } : {}),
    ...(entryResolved !== undefined
      ? {
          main: entryResolved.main,
          entryPath: entryResolved.entryPath,
        }
      : {}),
    ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
    ...(input.icon !== undefined ? { icon: input.icon } : {}),
    ...(activationEvents !== undefined ? { activationEvents } : {}),
    ...(normalizedPages !== undefined ? { pages: normalizedPages } : {}),
    ...(normalizedPanels !== undefined ? { panels: normalizedPanels } : {}),
    ...(cardsRes.value !== undefined ? { sessionCards: [...cardsRes.value] } : {}),
    ...(normalizedSelectionActions !== undefined
      ? { selectionActions: normalizedSelectionActions }
      : {}),
    ...(marketplacesRes.value !== undefined ? { marketplaces: [...marketplacesRes.value] } : {}),
    ...(input.uiModes !== undefined ? { modes: [...input.uiModes] } : {}),
    ...(settingsRes.value !== undefined ? { settings: [...settingsRes.value] } : {}),
    ...(permissions !== undefined ? { permissions } : {}),
    trustLevel: input.trustLevel,
  };
}

function parseStringOrArrayField(raw: unknown): string[] | null {
  if (typeof raw === 'string') return [raw];
  if (Array.isArray(raw) && raw.every((entry) => typeof entry === 'string')) return [...raw];
  return null;
}

async function resolveDirListField(
  pluginRoot: string,
  field: string,
  raw: unknown,
  diagnostics: PluginDiagnostic[],
): Promise<readonly string[]> {
  if (raw === undefined) return [];
  const entries = parseStringOrArrayField(raw);
  if (entries === null) {
    diagnostics.push({ severity: 'error', message: `"${field}" must be a string or string[]` });
    return [];
  }

  const resolved: string[] = [];
  for (const entry of entries) {
    if (!entry.startsWith('./')) {
      diagnostics.push({
        severity: 'error',
        message: `"${field}" path must start with "./" (got "${entry}")`,
      });
      continue;
    }
    const absolute = path.resolve(pluginRoot, entry);
    let real: string;
    try {
      real = await realpath(absolute);
    } catch {
      real = absolute;
    }
    const rootReal = await realpath(pluginRoot).catch(() => pluginRoot);
    if (!isWithin(real, rootReal)) {
      diagnostics.push({
        severity: 'error',
        message: `"${field}" path resolves outside the plugin (${entry})`,
      });
      continue;
    }
    if (!(await isDir(real))) {
      diagnostics.push({
        severity: 'warn',
        message: `"${field}" path is not a directory (${entry})`,
      });
      continue;
    }
    resolved.push(real);
  }
  return resolved;
}

async function resolvePluginPathField(input: {
  readonly pluginRoot: string;
  readonly field: string;
  readonly value: string;
  readonly diagnostics: PluginDiagnostic[];
  readonly severity?: PluginDiagnosticSeverity;
}): Promise<string | undefined> {
  const severity = input.severity ?? 'warn';
  if (!input.value.startsWith('./')) {
    input.diagnostics.push({
      severity,
      message: `"${input.field}" path must start with "./" (got "${input.value}")`,
    });
    return undefined;
  }
  const absolute = path.resolve(input.pluginRoot, input.value);
  let real: string;
  try {
    real = await realpath(absolute);
  } catch {
    real = absolute;
  }
  const rootReal = await realpath(input.pluginRoot).catch(() => input.pluginRoot);
  if (!isWithin(real, rootReal)) {
    input.diagnostics.push({
      severity,
      message: `"${input.field}" path resolves outside the plugin (${input.value})`,
    });
    return undefined;
  }
  return real;
}

function readSessionStart(
  raw: unknown,
  diagnostics: PluginDiagnostic[],
): PluginManifest['sessionStart'] {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) {
    diagnostics.push({ severity: 'warn', message: '"sessionStart" must be an object' });
    return undefined;
  }
  const skill = typeof raw['skill'] === 'string' ? raw['skill'].trim() : '';
  if (skill.length === 0) {
    diagnostics.push({
      severity: 'warn',
      message: '"sessionStart.skill" is required when sessionStart is present',
    });
    return undefined;
  }
  return { skill };
}

async function readSystemPrompt(
  pluginRoot: string,
  raw: Record<string, unknown>,
  diagnostics: PluginDiagnostic[],
): Promise<string | undefined> {
  const parts: string[] = [];
  if (raw['systemPrompt'] !== undefined && typeof raw['systemPrompt'] !== 'string') {
    diagnostics.push({ severity: 'warn', message: '"systemPrompt" must be a string' });
  }
  const inline = stringField(raw, 'systemPrompt');
  if (inline !== undefined) {
    const inlineBytes = Buffer.byteLength(inline, 'utf8');
    if (inlineBytes > PLUGIN_SYSTEM_PROMPT_MAX_BYTES) {
      diagnostics.push({
        severity: 'warn',
        message:
          `"systemPrompt" is ${inlineBytes} bytes, exceeding the ` +
          `${PLUGIN_SYSTEM_PROMPT_MAX_BYTES / 1024} KB limit; the field is ignored`,
      });
    } else {
      parts.push(inline);
    }
  }

  const pathValue = raw['systemPromptPath'];
  if (pathValue !== undefined) {
    if (typeof pathValue !== 'string') {
      diagnostics.push({ severity: 'warn', message: '"systemPromptPath" must be a string' });
    } else if (pathValue.trim().length === 0) {
      diagnostics.push({ severity: 'warn', message: '"systemPromptPath" must not be blank' });
    } else {
      const resolved = await resolvePluginPathField({
        pluginRoot,
        field: 'systemPromptPath',
        value: pathValue.trim(),
        diagnostics,
      });
      if (resolved !== undefined) {
        const fileStat = await stat(resolved).catch(() => undefined);
        if (fileStat === undefined || !fileStat.isFile()) {
          diagnostics.push({
            severity: 'warn',
            message: `"systemPromptPath" is not a file (${pathValue})`,
          });
        } else if (fileStat.size > PLUGIN_SYSTEM_PROMPT_MAX_BYTES) {
          diagnostics.push({
            severity: 'warn',
            message:
              `"systemPromptPath" is ${fileStat.size} bytes, exceeding the ` +
              `${PLUGIN_SYSTEM_PROMPT_MAX_BYTES / 1024} KB limit; the file is ignored (${pathValue})`,
          });
        } else {
          try {
            const content = (await readFile(resolved, 'utf8')).replace(/^\uFEFF/, '').trim();
            if (content.length > 0) parts.push(content);
          } catch (error) {
            diagnostics.push({
              severity: 'warn',
              message: `Failed to read "systemPromptPath" (${pathValue}): ${(error as Error).message}`,
            });
          }
        }
      }
    }
  }

  return parts.length === 0 ? undefined : parts.join('\n\n');
}

async function readMcpServers(
  pluginRoot: string,
  raw: unknown,
  diagnostics: PluginDiagnostic[],
): Promise<PluginManifest['mcpServers']> {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) {
    diagnostics.push({ severity: 'warn', message: '"mcpServers" must be an object' });
    return undefined;
  }

  const out: Record<string, McpServerConfig> = {};
  for (const [name, value] of Object.entries(raw)) {
    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      diagnostics.push({
        severity: 'warn',
        message: '"mcpServers" entries must have a non-empty name',
      });
      continue;
    }
    const parsed = McpServerConfigSchema.safeParse(value);
    if (!parsed.success) {
      diagnostics.push({
        severity: 'warn',
        message: `Invalid MCP server "${trimmedName}": ${parsed.error.message}`,
      });
      continue;
    }
    const normalized = await normalizePluginMcpServer({
      pluginRoot,
      name: trimmedName,
      config: parsed.data,
      diagnostics,
    });
    if (normalized !== undefined) out[trimmedName] = normalized;
  }
  return Object.keys(out).length === 0 ? undefined : out;
}

function readHooks(
  raw: unknown,
  diagnostics: PluginDiagnostic[],
): readonly HookDefConfig[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    diagnostics.push({ severity: 'warn', message: '"hooks" must be an array' });
    return undefined;
  }
  const out: HookDefConfig[] = [];
  const entries: readonly unknown[] = raw;
  entries.forEach((entry, i) => {
    const candidate: unknown = isObject(entry)
      ? {
          ...(entry['event'] !== undefined ? { event: entry['event'] } : {}),
          ...(entry['matcher'] !== undefined ? { matcher: entry['matcher'] } : {}),
          ...(entry['command'] !== undefined ? { command: entry['command'] } : {}),
          ...(entry['timeout'] !== undefined ? { timeout: entry['timeout'] } : {}),
        }
      : entry;
    const parsed = HookDefSchema.safeParse(candidate);
    if (!parsed.success) {
      diagnostics.push({
        severity: 'warn',
        message: `Invalid hook at index ${i}: ${parsed.error.message}`,
      });
    } else {
      out.push(parsed.data);
    }
  });
  return out.length === 0 ? undefined : out;
}

async function readCommands(
  pluginRoot: string,
  raw: unknown,
  diagnostics: PluginDiagnostic[],
): Promise<readonly PluginCommandEntry[] | undefined> {
  if (raw === undefined) return undefined;
  const entries = parseStringOrArrayField(raw);
  if (entries === null) {
    diagnostics.push({ severity: 'warn', message: '"commands" must be a string or string[]' });
    return undefined;
  }

  const files: PluginCommandEntry[] = [];
  for (const entry of entries) {
    const resolved = await resolvePluginPathField({
      pluginRoot,
      field: 'commands',
      value: entry,
      diagnostics,
    });
    if (resolved === undefined) continue;
    if (await isDir(resolved)) {
      files.push(...(await listMarkdownFilesRecursive(resolved)));
    } else if ((await isFile(resolved)) && resolved.endsWith('.md')) {
      files.push({ path: resolved, name: commandNameFromFile(resolved, path.dirname(resolved)) });
    } else {
      diagnostics.push({
        severity: 'warn',
        message: `"commands" entry must be a directory or .md file (${entry})`,
      });
    }
  }
  return files.length === 0 ? undefined : files.toSorted((a, b) => a.name.localeCompare(b.name));
}

async function listMarkdownFilesRecursive(root: string): Promise<readonly PluginCommandEntry[]> {
  const out: PluginCommandEntry[] = [];
  await walkMarkdown(root, root, out);
  return out;
}

async function walkMarkdown(
  root: string,
  dir: string,
  out: PluginCommandEntry[],
): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walkMarkdown(root, full, out);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      out.push({ path: full, name: commandNameFromFile(full, root) });
    }
  }
}

function commandNameFromFile(file: string, root: string): string {
  const relative = path.relative(root, file).replace(/\.md$/i, '');
  return relative.split(path.sep).join('/');
}

async function resolveVerifiedPluginFile(input: {
  readonly pluginRoot: string;
  readonly field: string;
  readonly relativePath: string;
  readonly displayValue: string;
  readonly diagnostics: PluginDiagnostic[];
  readonly severity?: PluginDiagnosticSeverity;
}): Promise<{ readonly targetReal: string; readonly rootReal: string; readonly fileStat: Awaited<ReturnType<typeof stat>> } | undefined> {
  const severity = input.severity ?? 'warn';
  const lexicalRoot = path.resolve(input.pluginRoot);
  const lexicalTarget = path.resolve(input.pluginRoot, input.relativePath);
  if (lexicalTarget === lexicalRoot || !isWithin(lexicalTarget, lexicalRoot)) {
    input.diagnostics.push({
      severity,
      message: `"${input.field}" path resolves outside the plugin (${input.displayValue})`,
    });
    return undefined;
  }
  let rootReal: string;
  try {
    rootReal = await realpath(input.pluginRoot);
  } catch {
    input.diagnostics.push({
      severity,
      message: `"${input.field}" plugin root cannot be resolved (${input.displayValue})`,
    });
    return undefined;
  }
  let targetReal: string;
  try {
    targetReal = await realpath(lexicalTarget);
  } catch {
    const parentReal = await realpath(path.dirname(lexicalTarget)).catch(() => undefined);
    if (parentReal !== undefined && !isWithin(parentReal, rootReal)) {
      input.diagnostics.push({
        severity,
        message: `"${input.field}" path resolves outside the plugin (${input.displayValue})`,
      });
      return undefined;
    }
    input.diagnostics.push({
      severity,
      message: `"${input.field}" file does not exist (${input.displayValue})`,
    });
    return undefined;
  }
  if (targetReal === rootReal || !isWithin(targetReal, rootReal)) {
    input.diagnostics.push({
      severity,
      message: `"${input.field}" path resolves outside the plugin (${input.displayValue})`,
    });
    return undefined;
  }
  const fileStat = await stat(targetReal).catch(() => undefined);
  if (fileStat === undefined || !fileStat.isFile()) {
    input.diagnostics.push({
      severity,
      message: `"${input.field}" is not a file (${input.displayValue})`,
    });
    return undefined;
  }
  return { targetReal, rootReal, fileStat };
}

async function readBackendField(
  pluginRoot: string,
  raw: unknown,
  diagnostics: PluginDiagnostic[],
): Promise<PluginBackendConfig | undefined> {
  if (raw === undefined) return undefined;

  let rawEntry: string;
  let env: Readonly<Record<string, string>> | undefined;
  let field = 'backend';

  if (typeof raw === 'string') {
    rawEntry = raw;
  } else if (isObject(raw)) {
    if (typeof raw['entry'] !== 'string') {
      diagnostics.push({
        severity: 'error',
        message: '"backend.entry" must be a non-empty relative .js, .mjs, or .cjs path',
      });
      return undefined;
    }
    rawEntry = raw['entry'];
    field = 'backend.entry';
    if (raw['env'] !== undefined) {
      const parsedEnv = z.record(z.string().min(1), z.string()).safeParse(raw['env']);
      if (!parsedEnv.success) {
        diagnostics.push({
          severity: 'error',
          message: 'Invalid "backend.env": expected an object of string environment variables',
        });
        return undefined;
      }
      if (Object.keys(parsedEnv.data).length > 0) {
        env = parsedEnv.data;
      }
    }
  } else {
    diagnostics.push({
      severity: 'error',
      message: '"backend" must be a relative module path string or { entry, env? } object',
    });
    return undefined;
  }

  const trimmed = rawEntry.trim();
  if (trimmed.length === 0) {
    diagnostics.push({
      severity: 'error',
      message: `"${field}" must be a non-empty string`,
    });
    return undefined;
  }
  if (
    path.isAbsolute(trimmed) ||
    trimmed.startsWith('\\') ||
    /^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed) ||
    trimmed.includes('\0') ||
    trimmed.split(/[\\/]+/).includes('..')
  ) {
    diagnostics.push({
      severity: 'error',
      message: `"${field}" path resolves outside the plugin (${rawEntry})`,
    });
    return undefined;
  }
  if (!BACKEND_JS_EXT_RE.test(trimmed)) {
    diagnostics.push({
      severity: 'error',
      message: `"${field}" must be a .js, .mjs, or .cjs file (${rawEntry})`,
    });
    return undefined;
  }

  const normalizedRel = trimmed.startsWith('./') ? trimmed : `./${trimmed}`;
  const verified = await resolveVerifiedPluginFile({
    pluginRoot,
    field,
    relativePath: normalizedRel,
    displayValue: rawEntry,
    diagnostics,
    severity: 'error',
  });
  if (verified === undefined) return undefined;
  if (!BACKEND_JS_EXT_RE.test(verified.targetReal)) {
    diagnostics.push({
      severity: 'error',
      message: `"${field}" resolved target must be a .js, .mjs, or .cjs file (${rawEntry})`,
    });
    return undefined;
  }
  const relPosix = path.relative(verified.rootReal, verified.targetReal).split(path.sep).join('/');
  return {
    entry: `./${relPosix}`,
    resolvedEntry: verified.targetReal,
    ...(env !== undefined ? { env } : {}),
  };
}

async function normalizePluginMcpServer(input: {
  readonly pluginRoot: string;
  readonly name: string;
  readonly config: McpServerConfig;
  readonly diagnostics: PluginDiagnostic[];
}): Promise<McpServerConfig | undefined> {
  const { config } = input;
  if (config.transport === 'http' || config.transport === 'sse') return config;

  let cwd = config.cwd;
  if (cwd !== undefined) {
    const resolvedCwd = await resolvePluginPathField({
      pluginRoot: input.pluginRoot,
      field: `mcpServers.${input.name}.cwd`,
      value: cwd,
      diagnostics: input.diagnostics,
    });
    if (resolvedCwd === undefined) return undefined;
    cwd = resolvedCwd;
  }

  let command = config.command;
  if (command.startsWith('./')) {
    const resolvedCommand = await resolvePluginPathField({
      pluginRoot: input.pluginRoot,
      field: `mcpServers.${input.name}.command`,
      value: command,
      diagnostics: input.diagnostics,
    });
    if (resolvedCommand === undefined) return undefined;
    command = resolvedCommand;
  } else if (command.includes('/') || path.isAbsolute(command)) {
    input.diagnostics.push({
      severity: 'warn',
      message: `"mcpServers.${input.name}.command" must be a PATH command or start with "./"`,
    });
    return undefined;
  }

  return { ...config, command, ...(cwd !== undefined ? { cwd } : {}) };
}

function readAuthor(raw: unknown): PluginManifest['author'] {
  if (typeof raw === 'string') return { name: raw };
  if (!isObject(raw)) return undefined;
  const name = stringField(raw, 'name');
  const email = stringField(raw, 'email');
  if (name === undefined && email === undefined) return undefined;
  return { name, email };
}

function readInterface(raw: unknown): PluginInterface | undefined {
  if (!isObject(raw)) return undefined;
  const out: PluginInterface = {
    displayName: stringField(raw, 'displayName'),
    shortDescription: stringField(raw, 'shortDescription'),
    longDescription: stringField(raw, 'longDescription'),
    developerName: stringField(raw, 'developerName'),
    websiteURL: stringField(raw, 'websiteURL'),
    defaultLocale: stringField(raw, 'defaultLocale'),
    locales: stringField(raw, 'locales'),
    mcpOverrides: readInterfaceOverrides(raw['mcpOverrides']),
    skillOverrides: readInterfaceOverrides(raw['skillOverrides']),
  };
  const hasAny = Object.values(out).some((value) => value !== undefined);
  return hasAny ? out : undefined;
}

function readInterfaceOverrides(raw: unknown): PluginInterface['mcpOverrides'] {
  if (!isObject(raw)) return undefined;
  const entries: Array<[string, PluginInterfaceOverride]> = [];
  for (const [name, value] of Object.entries(raw)) {
    if (!isObject(value)) continue;
    const override: PluginInterfaceOverride = {
      displayName: stringField(value, 'displayName'),
      description: stringField(value, 'description'),
      iconUrl: stringField(value, 'iconUrl'),
    };
    if (Object.values(override).some((field) => field !== undefined)) {
      entries.push([name, override]);
    }
  }
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

interface LocalesFieldRef {
  readonly field: 'locales' | 'interface.locales';
  readonly value: string;
}

function readLocalesField(
  raw: Record<string, unknown>,
  manifest: PluginManifest,
  diagnostics: PluginDiagnostic[],
): LocalesFieldRef | undefined {
  const topLevel = raw['locales'];
  if (topLevel !== undefined) {
    const value = typeof topLevel === 'string' ? topLevel.trim() : '';
    if (value.length > 0) return { field: 'locales', value };
    diagnostics.push({ severity: 'warn', message: '"locales" must be a non-empty relative path' });
  }
  const nested = manifest.interface?.locales;
  return nested === undefined ? undefined : { field: 'interface.locales', value: nested };
}

async function readInterfaceLocales(
  pluginRoot: string,
  ref: LocalesFieldRef | undefined,
  diagnostics: PluginDiagnostic[],
  allowCustomMessages = false,
): Promise<Readonly<Record<string, PluginLocaleEntry>> | undefined> {
  if (ref === undefined) return undefined;
  const { field, value } = ref;
  const localeRoot = await resolvePluginPathField({
    pluginRoot,
    field,
    value,
    diagnostics,
  });
  if (localeRoot === undefined) return undefined;
  if (!(await isDir(localeRoot))) {
    diagnostics.push({ severity: 'warn', message: `"${field}" path is not a directory` });
    return undefined;
  }
  let files: string[];
  try {
    files = await readdir(localeRoot);
  } catch (error) {
    diagnostics.push({
      severity: 'warn',
      message: `Failed to read "${field}": ${(error as Error).message}`,
    });
    return undefined;
  }
  const entries: Array<[string, PluginLocaleEntry]> = [];
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    const locale = file.slice(0, -'.json'.length);
    const real = await realpath(path.join(localeRoot, file)).catch(() => undefined);
    if (real === undefined || !isWithin(real, localeRoot) || !(await isFile(real))) {
      diagnostics.push({ severity: 'warn', message: `"${field}" file is invalid (${file})` });
      continue;
    }
    try {
      const raw: unknown = JSON.parse(withoutByteOrderMark(await readFile(real, 'utf8')));
      const localized = readLocaleEntry(raw, allowCustomMessages);
      if (localized === undefined) {
        diagnostics.push({
          severity: 'warn',
          message: `"${field}" file has no supported display fields (${file})`,
        });
        continue;
      }
      entries.push([locale, localized]);
    } catch (error) {
      diagnostics.push({
        severity: 'warn',
        message: `Failed to parse interface locale "${locale}": ${(error as Error).message}`,
      });
    }
  }
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

const UNSAFE_LOCALE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeLocaleMessageValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (depth >= 8 || !isObject(value)) return undefined;
  const out: Record<string, unknown> = {};
  let hasEntries = false;
  for (const [key, item] of Object.entries(value)) {
    if (UNSAFE_LOCALE_OBJECT_KEYS.has(key)) continue;
    const sanitized = sanitizeLocaleMessageValue(item, depth + 1);
    if (sanitized !== undefined) {
      out[key] = sanitized;
      hasEntries = true;
    }
  }
  return hasEntries ? out : undefined;
}

function sanitizeLocaleMessages(raw: Record<string, unknown>): Readonly<Record<string, unknown>> | undefined {
  const sanitized = sanitizeLocaleMessageValue(raw, 0);
  return isObject(sanitized) ? sanitized : undefined;
}

function readLocaleEntry(raw: unknown, allowCustomMessages = false): PluginLocaleEntry | undefined {
  if (!isObject(raw)) return undefined;
  const base = readInterface(raw);
  const localizedDisplayName = stringField(raw, 'displayName') ?? stringField(raw, 'name');
  const description = stringField(raw, 'description');
  const ui = readUiLocaleOverrides(raw);
  const messages = allowCustomMessages ? sanitizeLocaleMessages(raw) : undefined;
  if (
    base === undefined &&
    localizedDisplayName === undefined &&
    description === undefined &&
    ui === undefined &&
    messages === undefined
  ) {
    return undefined;
  }
  return {
    ...base,
    ...(localizedDisplayName !== undefined ? { displayName: localizedDisplayName } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(ui !== undefined ? { ui } : {}),
    ...(messages !== undefined ? { messages } : {}),
  };
}

function readUiLocaleOverrides(raw: Record<string, unknown>): PluginUiLocaleOverrides | undefined {
  const out: PluginUiLocaleOverrides = {
    pages: readTitleOverrides(raw['pages']),
    panels: readTitleOverrides(raw['panels']),
    sessionCards: readTitleOverrides(raw['sessionCards']),
    selectionActions: readTitleOverrides(raw['selectionActions']),
    marketplaces: readTitleOverrides(raw['marketplaces']),
    modes: readModeLocaleOverrides(raw),
    settings: readSettingOverrides(raw['settings']),
  };
  return Object.values(out).some((value) => value !== undefined) ? out : undefined;
}

async function readSelectionActionIcon(pluginRoot: string, rawIcon: string, diagnostics: PluginDiagnostic[], field: string): Promise<string | undefined> {
  const trimmed = rawIcon.trim();
  if (trimmed.startsWith('./') || isBareRelativeIconPath(trimmed)) {
    if (!/\.(?:svg|png|webp)$/i.test(trimmed)) { diagnostics.push({ severity: 'error', message: `"${field}" must use .svg, .png, or .webp (${trimmed})` }); return undefined; }
    const resolved = await readIconField(pluginRoot, trimmed, diagnostics, field);
    if (resolved === undefined) diagnostics.push({ severity: 'error', message: `Invalid "${field}" (${trimmed})` });
    return resolved;
  }
  if (BUILTIN_ICON_NAME_RE.test(trimmed)) return trimmed;
  diagnostics.push({ severity: 'error', message: `"${field}" must be "./*.svg|png|webp" or a builtin icon name (${trimmed})` });
  return undefined;
}

function mergeInlineSelectionActionLocales(base: Readonly<Record<string, PluginLocaleEntry>> | undefined, inline: Readonly<Record<string, Readonly<Record<string, string>>>>): Readonly<Record<string, PluginLocaleEntry>> | undefined {
  const keys = Object.keys(inline);
  if (keys.length === 0) return base;
  const out: Record<string, PluginLocaleEntry> = { ...base };
  for (const loc of keys) out[loc] = { ...out[loc], ui: { ...out[loc]?.ui, selectionActions: { ...inline[loc], ...out[loc]?.ui?.selectionActions } } };
  return out;
}

function readModeLocaleOverrides(
  raw: Record<string, unknown>,
): Readonly<Record<string, PluginUiSettingLocaleOverride>> | undefined {
  const merged = new Map<string, { title?: string; description?: string }>();
  const applyMap = (source: unknown): void => {
    const parsed = readSettingOverrides(source);
    if (parsed === undefined) return;
    for (const [id, item] of Object.entries(parsed)) {
      const current = merged.get(id) ?? {};
      merged.set(id, {
        title: item.title ?? current.title,
        description: item.description ?? current.description,
      });
    }
  };
  if (isObject(raw['ui'])) applyMap(raw['ui']['modes']);
  applyMap(raw['modes']);
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed.length === 0) continue;
    const match = /^(?:ui\.)?modes\.([A-Za-z0-9_.:-]+)\.(title|description)$/.exec(key);
    if (match === null) continue;
    const modeId = match[1]!;
    const field = match[2] as 'title' | 'description';
    const current = merged.get(modeId) ?? {};
    merged.set(modeId, { ...current, [field]: trimmed });
  }
  return merged.size === 0 ? undefined : Object.fromEntries(merged);
}

function readTitleOverrides(raw: unknown): Readonly<Record<string, string>> | undefined {
  if (!isObject(raw)) return undefined;
  const entries: Array<[string, string]> = [];
  for (const [id, value] of Object.entries(raw)) {
    const title =
      typeof value === 'string'
        ? value.trim()
        : isObject(value)
          ? (stringField(value, 'title') ?? '')
          : '';
    if (title.length > 0) entries.push([id, title]);
  }
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

function readSettingOverrides(
  raw: unknown,
): Readonly<Record<string, PluginUiSettingLocaleOverride>> | undefined {
  if (!isObject(raw)) return undefined;
  const entries: Array<[string, PluginUiSettingLocaleOverride]> = [];
  for (const [key, value] of Object.entries(raw)) {
    const override: PluginUiSettingLocaleOverride =
      typeof value === 'string'
        ? { title: value.trim() || undefined }
        : isObject(value)
          ? { title: stringField(value, 'title'), description: stringField(value, 'description') }
          : {};
    if (override.title !== undefined || override.description !== undefined) {
      entries.push([key, override]);
    }
  }
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
}

function stringField(raw: Record<string, unknown>, key: string): string | undefined {
  const value = raw[key];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function stringArrayField(raw: Record<string, unknown>, key: string): readonly string[] | undefined {
  const value = raw[key];
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    return undefined;
  }
  return value as readonly string[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWithin(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

async function isFile(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await stat(p)).isDirectory();
  } catch {
    return false;
  }
}
