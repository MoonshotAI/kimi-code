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
  'workspace:files',
  'workspace:git',
  'workspace:sessions',
  'workspace:all',
  'tools:register',
  'hooks:register',
  'commands:register',
  'mentions:register',
  'providers:register',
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

export const PLUGIN_STATIC_ACTIVATION_EVENTS = ['onStartup', 'onSessionOpen', 'onToolCall'] as const;
export type PluginActivationEvent = (typeof PLUGIN_STATIC_ACTIVATION_EVENTS)[number] | `onToolCall:${string}`;
const TOOL_CALL_ACTIVATION_EVENT_RE = /^onToolCall:[A-Za-z0-9_.:*-]{1,128}$/;
export const isKnownPluginActivationEvent = (v: string): v is PluginActivationEvent =>
  v === 'onStartup' || v === 'onSessionOpen' || v === 'onToolCall' || TOOL_CALL_ACTIVATION_EVENT_RE.test(v);

export const KNOWN_PLUGIN_ICON_NAMES = [
  'activity', 'alert-circle', 'alert-triangle', 'archive', 'arrow-down', 'arrow-left', 'arrow-right', 'arrow-up', 'arrow-up-right', 'at', 'attachment',
  'ban', 'bar-chart', 'bar-chart-2', 'bell', 'blocks', 'blur', 'bolt', 'book', 'book-open', 'bookmark', 'bot', 'box', 'browser', 'browser-pointer', 'bug',
  'calendar', 'calendar-close', 'calendar-schedule', 'calendar-todo', 'camera', 'chart-bar', 'chat-bubble', 'chat-new', 'check', 'check-check', 'check-circle', 'check-circle-2',
  'check-list', 'check-square', 'checkbox-checked', 'chevron-down', 'chevron-left', 'chevron-right', 'chevron-up', 'circle-alert', 'circle-check',
  'circle-check-filled', 'circle-empty', 'circle-help', 'clock', 'close', 'close-filled', 'cloud', 'code', 'collapse', 'compass', 'copy', 'cpu', 'credit-card', 'crosshair',
  'dark-mode', 'database', 'device-desktop', 'device-mobile', 'device-rotate', 'dots-horizontal', 'download', 'edit', 'edit-2', 'edit-3', 'emoji', 'eraser',
  'exclamation', 'expand', 'external-arrow', 'external-link', 'external-link-filled', 'eye', 'eye-off', 'file', 'file-diff', 'file-edit', 'file-off', 'file-plus', 'file-symlink', 'file-text', 'filter',
  'flame', 'flask', 'folder', 'folder-closed', 'folder-jump', 'folder-open', 'folder-plus', 'folder-solid', 'folder-symlink', 'folder-tree', 'follow-system',
  'ft-astro', 'ft-audio', 'ft-c', 'ft-cmake', 'ft-command', 'ft-console', 'ft-cpp', 'ft-csharp', 'ft-css', 'ft-dart', 'ft-database', 'ft-diff', 'ft-dll',
  'ft-docker', 'ft-editorconfig', 'ft-eslint', 'ft-exe', 'ft-file', 'ft-font', 'ft-git', 'ft-go', 'ft-graphql', 'ft-h', 'ft-html', 'ft-image', 'ft-jar',
  'ft-java', 'ft-javascript', 'ft-jsconfig', 'ft-json', 'ft-kotlin', 'ft-less', 'ft-license', 'ft-log', 'ft-lua', 'ft-makefile', 'ft-markdown', 'ft-mdx',
  'ft-npm', 'ft-pdf', 'ft-php', 'ft-pnpm', 'ft-powershell', 'ft-prettier', 'ft-prisma', 'ft-proto', 'ft-python', 'ft-r', 'ft-readme', 'ft-ruby', 'ft-rust',
  'ft-sass', 'ft-scala', 'ft-svelte', 'ft-svg', 'ft-swift', 'ft-toml', 'ft-tsconfig', 'ft-typescript', 'ft-video', 'ft-vite', 'ft-vitest', 'ft-vue',
  'ft-webpack', 'ft-xml', 'ft-yaml', 'ft-yarn', 'ft-zig', 'ft-zip', 'full-access', 'gen-title', 'git-branch', 'git-branch-cloud', 'git-commit', 'git-fork',
  'git-fork-cloud', 'git-fork-off', 'git-merge', 'git-pull-request', 'glob', 'globe', 'grid-dots', 'grid-filled', 'grip', 'hand', 'heart', 'help-circle', 'highlight',
  'histogram', 'history', 'home', 'hook', 'hotkey', 'image', 'image-off', 'inbox', 'info', 'kanban', 'key', 'key-arrow-down', 'key-arrow-left', 'key-arrow-right', 'key-arrow-up',
  'key-backspace', 'key-command', 'key-control', 'key-enter', 'key-option', 'key-plus', 'key-shift', 'key-tab', 'keyboard', 'kimi', 'layers', 'layout',
  'layout-dashboard', 'layout-grid', 'light-mode', 'line', 'link', 'link-2', 'link-off', 'list', 'list-checks', 'list-numbers', 'list-todo', 'lock', 'log-in',
  'log-out', 'mail', 'map-pin', 'mcp', 'message', 'message-circle', 'message-square', 'microphone', 'microscope', 'minus', 'mobile-filled', 'model', 'monitor', 'music', 'package',
  'panel-collapse', 'panel-collapse-right', 'panel-expand', 'panel-expand-right', 'pause', 'pen', 'pencil', 'pin', 'pip', 'play', 'plugin', 'plus', 'pointer',
  'power', 'printer', 'puzzle', 'redo', 'refresh', 'refresh-cw', 'robot', 'rocket', 'rotate-cw', 'screenshot', 'search', 'send', 'server', 'session-admin',
  'session-info', 'settings', 'settings-2', 'shape-circle', 'shape-square', 'shield', 'shield-check', 'shield-question', 'side-chat', 'skill', 'sliders',
  'sliders-filled', 'sliders-horizontal', 'sort', 'sparkles', 'sparkles-2', 'sparkling', 'star', 'star-outline', 'state-done', 'state-open', 'stop', 'tab-close',
  'tab-close-others', 'tab-close-right', 'tab-new-right', 'tabs-close-all', 'tag', 'target', 'terminal', 'text-wrap', 'text-wrap-disabled', 'thinking', 'tool',
  'tower', 'translate', 'trash', 'trash-2', 'tree-view', 'trending-up', 'typography', 'undo', 'unpin', 'user', 'user-filled', 'users', 'view-switch', 'volume', 'volume-off',
  'wand', 'wand-2', 'worktree-branch', 'wrench', 'x-circle', 'zap', 'zoom-scan',
] as const;

export type KnownPluginIconName = (typeof KNOWN_PLUGIN_ICON_NAMES)[number];
export const KNOWN_PLUGIN_ICON_NAME_SET: ReadonlySet<string> = new Set(KNOWN_PLUGIN_ICON_NAMES);
export const isKnownPluginIconName = (name: string): boolean => KNOWN_PLUGIN_ICON_NAME_SET.has(name);
const FALLBACK_POPULAR_PLUGIN_ICONS = ['plugin', 'activity', 'layers', 'terminal', 'globe'] as const;

export function extractPluginKimiUiClassNames(cssText: string): readonly string[] {
  const stripped = cssText
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""');
  const found = new Set<string>();
  const preludeRe = /(?:^|[;{}])([^;{}]*)\{/g;
  const classRe = /(?<![A-Za-z0-9_-])\.((?:kc-[a-z0-9_-]*[a-z0-9]))(?![A-Za-z0-9_-])/g;
  let preludeMatch: RegExpExecArray | null;
  while ((preludeMatch = preludeRe.exec(stripped)) !== null) {
    const prelude = preludeMatch[1] ?? '';
    let classMatch: RegExpExecArray | null;
    classRe.lastIndex = 0;
    while ((classMatch = classRe.exec(prelude)) !== null) {
      if (classMatch[1]) found.add(classMatch[1]);
    }
  }
  return [...found].toSorted((a, b) => a.localeCompare(b));
}

export const KNOWN_PLUGIN_KIMI_UI_CLASS_NAMES = [
  'kc-badge',
  'kc-badge--danger',
  'kc-badge--info',
  'kc-badge--success',
  'kc-badge--warning',
  'kc-badge-danger',
  'kc-badge-info',
  'kc-badge-success',
  'kc-badge-warning',
  'kc-breadcrumb',
  'kc-breadcrumb-back',
  'kc-breadcrumb-current',
  'kc-breadcrumb-sep',
  'kc-btn',
  'kc-btn--md',
  'kc-btn-danger',
  'kc-btn-ghost',
  'kc-btn-outline',
  'kc-btn-primary',
  'kc-card',
  'kc-container',
  'kc-detail-content',
  'kc-detail-hero',
  'kc-detail-identity',
  'kc-detail-section',
  'kc-detail-section-title',
  'kc-detail-tagline',
  'kc-detail-text',
  'kc-detail-title',
  'kc-detail-title-line',
  'kc-empty',
  'kc-grid',
  'kc-group',
  'kc-group-row',
  'kc-header',
  'kc-input',
  'kc-item-icon',
  'kc-item-icon--lg',
  'kc-kv',
  'kc-kv-key',
  'kc-kv-row',
  'kc-kv-value',
  'kc-list-item',
  'kc-list-item-action',
  'kc-list-item-icon',
  'kc-list-item-label',
  'kc-list-item-meta',
  'kc-modal',
  'kc-modal-backdrop',
  'kc-modal-foot',
  'kc-modal-head',
  'kc-modal-title',
  'kc-page',
  'kc-page--full',
  'kc-page-actions',
  'kc-page-header',
  'kc-page-header-left',
  'kc-page-subtitle',
  'kc-page-tab',
  'kc-page-tabs',
  'kc-page-title',
  'kc-pill',
  'kc-pills',
  'kc-prose',
  'kc-reveal',
  'kc-row',
  'kc-row--static',
  'kc-row-actions',
  'kc-row-body',
  'kc-row-desc',
  'kc-row-grid',
  'kc-row-head',
  'kc-row-list',
  'kc-row-main',
  'kc-row-meta',
  'kc-row-text',
  'kc-row-title',
  'kc-row-title-line',
  'kc-search',
  'kc-search-icon',
  'kc-search-input',
  'kc-section',
  'kc-section-title',
  'kc-seg',
  'kc-seg-item',
  'kc-select',
  'kc-status',
  'kc-status--danger',
  'kc-status--info',
  'kc-status--muted',
  'kc-status--success',
  'kc-status--warning',
  'kc-status-dot',
  'kc-table',
  'kc-tag',
  'kc-textarea',
  'kc-toolbar',
  'kc-workbench',
  'kc-workbench-body',
  'kc-workbench-header',
  'kc-workbench-item',
  'kc-workbench-main',
  'kc-workbench-rail',
] as const;

export type KnownPluginKimiUiClassName = (typeof KNOWN_PLUGIN_KIMI_UI_CLASS_NAMES)[number];
export const KNOWN_PLUGIN_KIMI_UI_CLASS_SET: ReadonlySet<string> = new Set(
  KNOWN_PLUGIN_KIMI_UI_CLASS_NAMES,
);
export const isKnownPluginKimiUiClassName = (name: string): boolean =>
  KNOWN_PLUGIN_KIMI_UI_CLASS_SET.has(name);

const FALLBACK_LAYOUT_KIMI_UI_CLASSES = [
  'kc-page',
  'kc-workbench',
  'kc-workbench-rail',
  'kc-workbench-main',
  'kc-page-header',
  'kc-row-list',
  'kc-group',
] as const;

const SEMANTIC_KIMI_UI_CLASS_HINTS: Readonly<Record<string, readonly KnownPluginKimiUiClassName[]>> = {
  'kc-list': ['kc-row-list', 'kc-row-grid'],
  'kc-tab': ['kc-page-tab', 'kc-seg-item'],
  'kc-tabs': ['kc-page-tabs', 'kc-seg'],
  'kc-segmented': ['kc-seg', 'kc-pills'],
  'kc-seg-btn': ['kc-seg-item', 'kc-pill'],
  'kc-sidebar': ['kc-workbench-rail'],
  'kc-rail': ['kc-workbench-rail'],
  'kc-nav': ['kc-workbench-rail', 'kc-page-tabs'],
  'kc-nav-item': ['kc-workbench-item', 'kc-page-tab'],
  'kc-main': ['kc-workbench-main', 'kc-page'],
  'kc-body': ['kc-workbench-body', 'kc-row-body'],
  'kc-content': ['kc-workbench-body', 'kc-detail-content'],
  'kc-page-body': ['kc-workbench-body', 'kc-page'],
  'kc-page-content': ['kc-workbench-body', 'kc-detail-content'],
  'kc-title': ['kc-page-title', 'kc-section-title', 'kc-row-title'],
  'kc-subtitle': ['kc-page-subtitle', 'kc-row-desc', 'kc-detail-tagline'],
  'kc-actions': ['kc-page-actions', 'kc-row-actions'],
  'kc-box': ['kc-group', 'kc-row-list'],
  'kc-panel': ['kc-workbench', 'kc-page'],
  'kc-row-between': ['kc-page-header', 'kc-group-row', 'kc-row'],
};

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    let prev = dp[0]!; dp[0] = i;
    for (let j = 1; j <= b.length; j += 1) { const t = dp[j]!; dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; }
  }
  return dp[b.length]!;
}

function rankSimilarCatalogNames(input: {
  readonly target: string;
  readonly candidates: readonly string[];
  readonly fallback: readonly string[];
  readonly limit: number;
  readonly maxCap: number;
  readonly tokenSource: string;
  readonly candidateTokens: (cand: string) => readonly string[];
  readonly skip?: (cand: string) => boolean;
}): readonly string[] {
  const tokens = input.tokenSource.split(/[-_]+/).filter((p) => p.length >= 2);
  const maxDist = Math.max(2, Math.min(input.maxCap, Math.floor(input.target.length / 2)));
  const scored: Array<{ readonly name: string; readonly score: number }> = [];
  for (const cand of input.candidates) {
    if (input.skip?.(cand)) continue;
    const dist = editDistance(input.target, cand);
    const parts = input.candidateTokens(cand);
    const sub =
      cand.includes(input.target) ||
      input.target.includes(cand) ||
      tokens.some((tok) => parts.includes(tok));
    if (sub || dist <= maxDist) {
      scored.push({ name: cand, score: (sub ? 0 : 10) + dist });
    }
  }
  return scored.length === 0
    ? input.fallback.slice(0, input.limit)
    : scored
        .toSorted((a, b) => (a.score !== b.score ? a.score - b.score : a.name.localeCompare(b.name)))
        .slice(0, input.limit)
        .map((e) => e.name);
}

export function suggestSimilarPluginKimiUiClassNames(
  rawName: string,
  limit = 4,
): readonly string[] {
  const target = rawName.trim().toLowerCase();
  if (!target) return FALLBACK_LAYOUT_KIMI_UI_CLASSES.slice(0, limit);
  const direct = SEMANTIC_KIMI_UI_CLASS_HINTS[target];
  if (direct !== undefined) return direct.slice(0, limit);
  return rankSimilarCatalogNames({
    target,
    candidates: KNOWN_PLUGIN_KIMI_UI_CLASS_NAMES,
    fallback: FALLBACK_LAYOUT_KIMI_UI_CLASSES,
    limit,
    maxCap: 5,
    tokenSource: target.replace(/^kc-/, ''),
    candidateTokens: (cand) => cand.slice(3).split(/[-_]+/),
  });
}

export function suggestSimilarPluginIconNames(rawName: string, limit = 5): readonly string[] {
  const target = rawName.trim().toLowerCase();
  if (!target) return FALLBACK_POPULAR_PLUGIN_ICONS.slice(0, limit);
  return rankSimilarCatalogNames({
    target,
    candidates: KNOWN_PLUGIN_ICON_NAMES,
    fallback: FALLBACK_POPULAR_PLUGIN_ICONS,
    limit,
    maxCap: 4,
    tokenSource: target,
    candidateTokens: (cand) => cand.split('-'),
    skip: (cand) => cand.startsWith('ft-') && !target.startsWith('ft-'),
  });
}

const FORBIDDEN_ORIGIN_CHARS_RE = /[\s\x00-\x1f\x7f;,'"`\\?#@]/;
const WILDCARD_HTTPS_ORIGIN_RE =
  /^https:\/\/\*\.([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)(?::([1-9]\d{0,4}))?$/i;
const LOOPBACK_PORT_WILDCARD_ORIGIN_RE = /^(https?):\/\/(127\.0\.0\.1|localhost):\*$/i;
const LEADING_ZERO_PORT_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/]*:0\d*(?:$|\/)/;
export const DEFAULT_BLOCKED_HOST_LOOPBACK_PORTS: ReadonlySet<number> = new Set([10086]);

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
    const loopbackWildcard = LOOPBACK_PORT_WILDCARD_ORIGIN_RE.exec(candidate);
    if (loopbackWildcard !== null) {
      return `${loopbackWildcard[1]!.toLowerCase()}://${loopbackWildcard[2]!.toLowerCase()}:*`;
    }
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
      'Network origin must be a valid https:// origin (or strict https://*.domain.tld subdomain wildcard) or http(s)://localhost / http(s)://127.0.0.1 origin (including :* dynamic port wildcard on loopback only) without whitespace, control characters, subpaths, query, hash, or port 0',
  })
  .transform((value) => normalizePluginNetworkOrigin(value)!);

const REMOVED_LEGACY_PERMISSION_KEYS = [
  'connectableOrigins',
  'optionalScopes',
  'optionalNetwork',
] as const;

export const PluginPermissionsSchema = z
  .looseObject({
    network: z.array(PluginUiNetworkOriginSchema).optional(),
    sandbox: z.array(PluginSandboxPermissionSchema).optional(),
    scopes: z.array(PluginPermissionScopeSchema).optional(),
    kap: z.array(PluginPermissionScopeSchema).optional(),
  })
  .superRefine((obj, ctx) => {
    for (const removedKey of REMOVED_LEGACY_PERMISSION_KEYS) {
      if (Object.hasOwn(obj, removedKey) && obj[removedKey] !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: [removedKey],
          message: `Permission field "${removedKey}" has been removed`,
        });
      }
    }
  })
  .transform(({ network, sandbox, scopes, kap }) => {
    const mergedScopes =
      scopes !== undefined || kap !== undefined
        ? Array.from(new Set([...(scopes ?? []), ...(kap ?? [])]))
        : undefined;
    return {
      ...(network !== undefined ? { network } : {}),
      ...(sandbox !== undefined ? { sandbox } : {}),
      ...(mergedScopes !== undefined ? { scopes: mergedScopes } : {}),
    };
  });

export interface PluginUiPermissions {
  readonly network?: readonly string[];
  readonly sandbox?: readonly PluginSandboxPermission[];
  readonly scopes?: readonly PluginPermissionScope[];
}

export const PluginUiPermissionsSchema = PluginPermissionsSchema;

export const PluginUiSettingOptionSchema = z.object({
  label: z.string().trim().min(1),
  value: z.string(),
});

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

export const PluginContributedPageSchema = z.object({
  id: contributionIdSchema,
  title: z.string().trim().min(1),
  icon: z.string().trim().min(1).optional(),
  url: z.string().trim().min(1).optional(),
});
export type PluginContributedPage = z.infer<typeof PluginContributedPageSchema>;

export const PluginContributedPanelSchema = PluginContributedPageSchema.extend({
  expandable: z.boolean().optional(),
  keepAlive: z.boolean().optional(),
});
export type PluginContributedPanel = z.infer<typeof PluginContributedPanelSchema>;

export const PluginContributedSessionCardSchema = z.object({
  id: contributionIdSchema,
  title: z.string().trim().min(1),
  url: z.string().trim().min(1).optional(),
  order: z.number().optional(),
  collapsed: z.boolean().optional(),
});
export type PluginContributedSessionCard = z.infer<typeof PluginContributedSessionCardSchema>;

export const PluginSelectionActionTitleInputSchema = z.union([
  z.string().trim().min(1),
  z.record(z.string().trim().min(1), z.string().trim().min(1)).refine((m) => Object.keys(m).length > 0, {
    error: 'selectionAction title object must contain at least one locale entry',
  }),
]);
export const PluginSelectionActionInputSchema = z.object({
  id: contributionIdSchema,
  title: PluginSelectionActionTitleInputSchema,
  icon: z.string().trim().min(1).optional(),
});
export type PluginSelectionActionInput = z.infer<typeof PluginSelectionActionInputSchema>;

export const PluginContributedSelectionActionSchema = z.object({
  id: contributionIdSchema,
  title: z.string().trim().min(1),
  icon: z.string().trim().min(1).optional(),
});
export type PluginContributedSelectionAction = z.infer<typeof PluginContributedSelectionActionSchema>;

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

export const PluginContributedMarketplaceSchema = z.object({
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
});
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
  readonly activationEvents?: readonly string[];
  readonly pages?: readonly PluginContributedPage[];
  readonly panels?: readonly PluginContributedPanel[];
  readonly sessionCards?: readonly PluginContributedSessionCard[];
  readonly selectionActions?: readonly PluginContributedSelectionAction[];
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
  for (const key of ['scopes', 'kap', 'kimi'] as const) {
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
    record['kimi'] !== undefined ||
    record['kap'] !== undefined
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

export function isPluginLoopbackHostname(urlHostname: string): boolean {
  let end = urlHostname.length;
  while (end > 0 && urlHostname.charCodeAt(end - 1) === 46) end -= 1;
  const host = urlHostname.slice(0, end).toLowerCase();
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '0.0.0.0' ||
    host === '[::1]' ||
    host === '::1' ||
    host === '[::]' ||
    host === '::' ||
    host.startsWith('[::ffff:7f') ||
    host.startsWith('::ffff:127.') ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  );
}

export function isBlockedLoopbackTargetUrl(
  targetUrl: string,
  extraBlockedPorts?: Iterable<number>,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return false;
  }
  const proto = parsed.protocol.toLowerCase();
  if (proto !== 'http:' && proto !== 'https:' && proto !== 'ws:' && proto !== 'wss:') {
    return false;
  }
  if (!isPluginLoopbackHostname(parsed.hostname)) {
    return false;
  }
  const defaultPort = proto === 'https:' || proto === 'wss:' ? 443 : 80;
  const portNum = parsed.port !== '' ? Number(parsed.port) : defaultPort;
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return false;
  }
  if (DEFAULT_BLOCKED_HOST_LOOPBACK_PORTS.has(portNum)) {
    return true;
  }
  if (extraBlockedPorts !== undefined) {
    for (const blocked of extraBlockedPorts) {
      if (Number.isInteger(blocked) && blocked === portNum) return true;
    }
  }
  return false;
}

export function isUrlAllowedAgainstOriginList(
  targetUrl: string,
  allowedOrigins: readonly string[] | undefined,
): boolean {
  if (allowedOrigins === undefined || allowedOrigins.length === 0) return false;
  if (LEADING_ZERO_PORT_RE.test(targetUrl)) return false;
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
  const targetPortNum = Number(targetPort);
  if (!Number.isInteger(targetPortNum) || targetPortNum < 1 || targetPortNum > 65535) {
    return false;
  }

  for (const rawAllowed of allowedOrigins) {
    const allowed = normalizePluginNetworkOrigin(rawAllowed);
    if (allowed === undefined) continue;
    const loopbackWildcard = LOOPBACK_PORT_WILDCARD_ORIGIN_RE.exec(allowed);
    if (loopbackWildcard !== null) {
      const allowedProtocol = `${loopbackWildcard[1]!.toLowerCase()}:`;
      const allowedHost = loopbackWildcard[2]!.toLowerCase();
      if (url.protocol === allowedProtocol && targetHost === allowedHost) {
        return true;
      }
      continue;
    }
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

export interface PluginNetworkFetchAllowOptions {
  readonly blockedLoopbackPorts?: Iterable<number>;
}

export function isPluginNetworkFetchUrlAllowed(
  targetUrl: string,
  effectivePermissions?: PluginUiPermissions,
  options?: PluginNetworkFetchAllowOptions,
): boolean {
  if (isBlockedLoopbackTargetUrl(targetUrl, options?.blockedLoopbackPorts)) {
    return false;
  }
  const origins = normalizeUiPermissions(effectivePermissions).network;
  return isUrlAllowedAgainstOriginList(targetUrl, origins);
}

export const PLUGIN_PROVIDER_ID_REGEX = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export const PLUGIN_PROVIDER_CAPABILITIES = [
  'thinking',
  'always_thinking',
  'image_in',
  'video_in',
] as const;

export type PluginProviderCapability = (typeof PLUGIN_PROVIDER_CAPABILITIES)[number];

export const PLUGIN_PROVIDER_EFFORTS = [
  'off',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;

export type PluginProviderEffort = (typeof PLUGIN_PROVIDER_EFFORTS)[number];

export interface PluginAgentModelSpec {
  id: string;
  name?: string;
  wireModel?: string;
  maxContextSize?: number;
  capabilities?: PluginProviderCapability[];
  supportEfforts?: PluginProviderEffort[];
  defaultEffort?: PluginProviderEffort;
  effortWireModels?: Partial<Record<PluginProviderEffort, string>>;
}

export interface RegisterPluginAgentInput {
  id: string;
  name: string;
  models: PluginAgentModelSpec[];
}

export type RegisterPluginProviderInput = RegisterPluginAgentInput;

export type PluginAgentPromptBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; data: string };

export type PluginAgentSessionEvent =
  | { type: 'reasoning' | 'thought_delta'; text: string }
  | { type: 'text' | 'text_delta'; text: string }
  | {
      type: 'tool';
      id: string;
      name?: string;
      title?: string;
      kind?: string;
      input?: unknown;
      locations?: Array<{ path: string; line?: number }>;
      diff?: { path: string; oldText?: string; newText: string };
      outputText?: string;
      status?: 'pending' | 'in_progress' | 'completed' | 'failed';
      isError?: boolean;
    }
  | {
      type: 'retry';
      attempt: number;
      maxAttempts: number;
      nextAttempt?: number;
      delayMs: number;
      error: { name?: string; message: string; statusCode?: number };
    }
  | { type: 'todos'; items: Array<{ title: string; status: 'pending' | 'in_progress' | 'done' }> }
  | { type: 'notification'; title: string; body: string; severity?: 'info' | 'warning' | 'error' }
  | { type: 'context_usage'; usedTokens: number; maxTokens: number }
  | { type: 'compaction'; status: 'in_progress' | 'completed' | 'failed' | 'cancelled' }
  | { type: 'usage'; inputTokens?: number; outputTokens?: number; cachedReadTokens?: number; cachedWriteTokens?: number };

export interface PluginAgentApprovalRequest {
  toolCallId?: string;
  toolName?: string;
  action?: string;
  description: string;
  command?: string;
  path?: string;
  cwd?: string;
}

export interface PluginAgentApprovalResponse {
  approved: boolean;
  scope?: 'once' | 'session';
  reason?: string;
}

export interface PluginAgentQuestionRequest {
  questions: Array<{
    question: string;
    header?: string;
    multiSelect?: boolean;
    options: Array<{ label: string; description?: string }>;
  }>;
}

export interface PluginAgentQuestionResponse {
  answers: Record<string, string>;
  dismissed?: boolean;
}

export interface PluginAgentSessionBridge {
  readonly sessionId: string;
  readonly agentId: string;
  readonly persistence?: string;
  readonly externalSessionId?: string;
  emit(event: PluginAgentSessionEvent): void;
  requestApproval(req: PluginAgentApprovalRequest): Promise<PluginAgentApprovalResponse>;
  requestQuestion(req: PluginAgentQuestionRequest): Promise<PluginAgentQuestionResponse>;
}

export interface PluginAgentTurnInput {
  turnId: number;
  modelId: string;
  wireModel: string;
  effort: string;
  cwd: string;
  workspaceRoot: string;
  permissionMode: string;
  resetSession: boolean;
  priorContext: string;
  persistence?: string;
  prompt: PluginAgentPromptBlock[];
  signal: AbortSignal;
}

export interface PluginAgentTurnResult {
  persistence?: string;
  externalSessionId?: string;
  text?: string;
  stopReason?: string;
  sessionMissing?: boolean;
}

export interface PluginAgentSteerInput {
  prompt: PluginAgentPromptBlock[];
}

export interface PluginAgentSteerResult {
  handled?: boolean;
}

export interface PluginAgentCompactResult {
  persistence?: string;
  externalSessionId?: string;
  unsupported?: boolean;
}

export interface PluginAgentSessionController {
  send(turn: PluginAgentTurnInput): PluginAgentTurnResult | Promise<PluginAgentTurnResult>;
  steer?(input: PluginAgentSteerInput): PluginAgentSteerResult | void | Promise<PluginAgentSteerResult | void>;
  compact?(instruction?: string): PluginAgentCompactResult | void | Promise<PluginAgentCompactResult | void>;
  cancel?(): void | Promise<void>;
  close?(): void | Promise<void>;
}

export interface RegisterPluginAgentSpec {
  id: string;
  name: string;
  models: PluginAgentModelSpec[];
  openSession(
    session: PluginAgentSessionBridge,
  ): PluginAgentSessionController | Promise<PluginAgentSessionController>;
}

export interface AcpLaunchContext {
  sessionId: string;
  agentId: string;
  cwd: string;
  workspaceRoot: string;
  modelId: string;
  wireModel: string;
  effort: string;
  permissionMode: string;
  persistence?: string;
}

export interface AcpLaunchSpec {
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
}

export interface RegisterPluginAcpAgentSpec {
  id: string;
  name: string;
  models: PluginAgentModelSpec[];
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  resolveLaunch?: (ctx: AcpLaunchContext) => AcpLaunchSpec | Promise<AcpLaunchSpec>;
  resolveAuthFallbackLaunch?: (
    ctx: AcpLaunchContext,
  ) => AcpLaunchSpec | undefined | Promise<AcpLaunchSpec | undefined>;
  onOutputLine?: (info: {
    stream: 'stderr' | 'stdout';
    line: string;
    emit: (ev: PluginAgentSessionEvent) => void;
  }) => void;
  onTurnEnd?: (info: {
    stopReason?: string;
    lastText: string;
  }) => { failed: true; message: string } | void;
}

export interface PluginNodeHost {
  getSettings(): Promise<Record<string, unknown>>;
  onSettingsChange(listener: (nextSettings: Record<string, unknown>) => void): { dispose(): void };
  setDiagnostics(items: Array<{ severity: 'info' | 'warn' | 'error'; message: string }>): Promise<void>;
  agents: {
    register(spec: RegisterPluginAgentSpec): Promise<{ dispose(): void }>;
    registerAcp(spec: RegisterPluginAcpAgentSpec): Promise<{ dispose(): void }>;
    unregister(id: string): Promise<void>;
  };
}

const PluginProviderModelIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine(
    (val) => !val.startsWith('/') && !val.endsWith('/') && !/\s/.test(val) && !hasAsciiControlCharacter(val),
    {
      error: 'Model id must be a non-empty identifier without whitespace, control characters, or leading/trailing "/"',
    },
  );

const PluginProviderEffortSchema = z.enum(PLUGIN_PROVIDER_EFFORTS);
const PluginProviderCapabilitySchema = z.enum(PLUGIN_PROVIDER_CAPABILITIES);

export const PluginProviderModelInputSchema = z.object({
  id: PluginProviderModelIdSchema,
  name: z.string().trim().min(1).optional(),
  wireModel: z.string().trim().min(1).optional(),
  maxContextSize: z.number().int().positive().optional(),
  capabilities: z.array(PluginProviderCapabilitySchema).optional(),
  supportEfforts: z.array(PluginProviderEffortSchema).optional(),
  defaultEffort: PluginProviderEffortSchema.optional(),
  effortWireModels: z
    .partialRecord(PluginProviderEffortSchema, z.string().trim().min(1))
    .optional(),
});

export const RegisterPluginAgentInputSchema = z
  .object({
    id: z
      .string()
      .trim()
      .regex(PLUGIN_PROVIDER_ID_REGEX, {
        error: 'Provider id must match /^[a-z0-9][a-z0-9._-]{0,63}$/',
      }),
    name: z.string().trim().min(1).max(128),
    models: z.array(PluginProviderModelInputSchema).min(1).max(256),
  })
  .superRefine((val, ctx) => {
    const seen = new Set<string>();
    val.models.forEach((model, idx) => {
      if (seen.has(model.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['models', idx, 'id'],
          message: `Duplicate model id "${model.id}" in provider "${val.id}"`,
        });
      }
      seen.add(model.id);
    });
  });

export const RegisterPluginProviderInputSchema = RegisterPluginAgentInputSchema;
