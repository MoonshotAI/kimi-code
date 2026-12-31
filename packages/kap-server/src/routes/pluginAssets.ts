import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path, { extname } from 'node:path';

import {
  buildPluginAssetCsp,
  checkPluginApiVersionCompatibility,
  IFlagService,
  IPluginService,
  IPluginUiGovernanceService,
  normalizePluginId,
  type PluginInfo,
  type PluginManifest,
  type PluginUiPermissions,
  type Scope,
  UI_PLUGINS_FLAG_ID,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { defineRoute } from '../middleware/defineRoute';
import {
  PLUGIN_BRIDGE_JS,
  renderPluginHostHtml,
} from '../services/plugins/pluginBridgeRuntime';
import { PLUGIN_KIMI_UI_CSS } from '../services/plugins/pluginKimiUiCss';

export function createPluginAssetToken(): string {
  return randomBytes(32).toString('base64url');
}

export function derivePluginAssetToken(serverSecret: string, pluginId: string): string {
  return createHmac('sha256', serverSecret)
    .update(`plugin-asset:v1:${normalizePluginId(pluginId.trim())}`)
    .digest('base64url');
}

export function verifyPluginAssetToken(candidate: string, expected: string): boolean {
  if (candidate.length === 0 || expected.length === 0) return false;
  const left = Buffer.from(candidate, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  if (left.byteLength !== right.byteLength) return false;
  return timingSafeEqual(left, right);
}

export function verifyPluginAssetTokenForPlugin(
  serverSecret: string,
  candidateToken: string,
  pluginId: string,
): boolean {
  if (serverSecret.length === 0 || candidateToken.length === 0) return false;
  const expected = derivePluginAssetToken(serverSecret, pluginId);
  return verifyPluginAssetToken(candidateToken, expected);
}

interface PluginAssetsReply {
  code(status: number): PluginAssetsReply;
  type(mime: string): PluginAssetsReply;
  header(name: string, value: string): PluginAssetsReply;
  send(payload?: unknown): unknown;
}

interface PluginAssetsRouteHost {
  get(
    path: string,
    options: { preHandler: unknown[]; schema?: Record<string, unknown> },
    handler: (
      req: {
        id: string;
        body: unknown;
        params: unknown;
        query?: unknown;
        headers: Record<string, unknown>;
      },
      reply: { send(payload: unknown): unknown },
    ) => Promise<void> | void,
  ): unknown;
}

const runtimeAssetParamSchema = z.object({
  asset_token: z.string().min(1),
});

const hostHtmlQuerySchema = z.object({
  pluginId: z.string().min(1).optional(),
  plugin_id: z.string().min(1).optional(),
  mode: z.enum(['primary', 'sessionCard', 'page', 'panel', 'marketplacePage']).optional(),
  cardId: z.string().min(1).optional(),
  pageId: z.string().min(1).optional(),
  panelId: z.string().min(1).optional(),
  marketplaceId: z.string().min(1).optional(),
  nonce: z.string().optional(),
  theme: z.enum(['light', 'dark']).optional(),
  v: z.string().optional(),
});

const pluginAssetWildcardParamSchema = z.object({
  asset_token: z.string().min(1),
  plugin_id: z.string().min(1),
  '*': z.string().optional(),
});

const BRIDGE_JS_BYTES = Buffer.from(PLUGIN_BRIDGE_JS, 'utf8');
const BRIDGE_JS_ETAG = sha256Etag(BRIDGE_JS_BYTES);
const KIMI_UI_CSS_BYTES = Buffer.from(PLUGIN_KIMI_UI_CSS, 'utf8');
const KIMI_UI_CSS_ETAG = sha256Etag(KIMI_UI_CSS_BYTES);

const BLOCKED_BACKEND_TOP_DIRS = new Set([
  'backend',
  'mcp',
  'mcp-server',
  'mcp-servers',
  'mcp_servers',
  'server',
  'hooks',
]);

const SKIPPED_IMPORTMAP_SCAN_TOP_DIRS = new Set([
  ...BLOCKED_BACKEND_TOP_DIRS,
  'node_modules',
  'skills',
  'agents',
  'commands',
  'locales',
]);

const MAX_IMPORTMAP_MODULE_FILES = 512;
const FRONTEND_JS_MODULE_EXT_RE = /\.(?:m?js)$/i;

export function registerPluginAssetRoutes(
  app: PluginAssetsRouteHost,
  core: Scope,
  serverSecret: string,
  serverVersion = '0.0.0',
): void {
  const serveAuthorizedRuntimeStatic = async (
    req: { params: { asset_token: string }; headers: Record<string, unknown> },
    reply: unknown,
    bytes: Buffer,
    etag: string,
    contentType: string,
  ): Promise<void> => {
    const assetReply = reply as PluginAssetsReply;
    if (!(await isRuntimeAssetAuthorized(core, serverSecret, req.params.asset_token))) {
      sendNotFound(assetReply);
      return;
    }
    sendImmutableValidatedAsset({
      reqHeaders: req.headers,
      reply: assetReply,
      bytes,
      etag,
      contentType,
      csp: buildPluginAssetCsp({}),
    });
  };

  const bridgeRoute = defineRoute(
    {
      method: 'GET',
      path: '/plugin-assets/{asset_token}/_runtime/bridge.js',
      params: runtimeAssetParamSchema,
      rawResponse: {
        200: { type: 'string' },
      },
      rawErrorStatus: true,
      description: 'Serve the sandboxed plugin frontend bridge ES module',
      tags: ['plugins'],
      operationId: 'getPluginRuntimeBridgeJs',
      hide: true,
    },
    (req, reply) =>
      serveAuthorizedRuntimeStatic(
        req,
        reply,
        BRIDGE_JS_BYTES,
        BRIDGE_JS_ETAG,
        'text/javascript; charset=utf-8',
      ),
  );
  app.get(
    bridgeRoute.path,
    bridgeRoute.options,
    bridgeRoute.handler as Parameters<PluginAssetsRouteHost['get']>[2],
  );

  const kimiUiCssRoute = defineRoute(
    {
      method: 'GET',
      path: '/plugin-assets/{asset_token}/_runtime/kimi-ui.css',
      params: runtimeAssetParamSchema,
      rawResponse: {
        200: { type: 'string' },
      },
      rawErrorStatus: true,
      description: 'Serve the native Kimi Code harmonious .kc-* stylesheet for sandboxed plugins',
      tags: ['plugins'],
      operationId: 'getPluginRuntimeKimiUiCss',
      hide: true,
    },
    (req, reply) =>
      serveAuthorizedRuntimeStatic(
        req,
        reply,
        KIMI_UI_CSS_BYTES,
        KIMI_UI_CSS_ETAG,
        'text/css; charset=utf-8',
      ),
  );
  app.get(
    kimiUiCssRoute.path,
    kimiUiCssRoute.options,
    kimiUiCssRoute.handler as Parameters<PluginAssetsRouteHost['get']>[2],
  );

  const hostHtmlRoute = defineRoute(
    {
      method: 'GET',
      path: '/plugin-assets/{asset_token}/_runtime/host.html',
      params: runtimeAssetParamSchema,
      querystring: hostHtmlQuerySchema,
      rawResponse: {
        200: { type: 'string' },
      },
      rawErrorStatus: true,
      description: 'Serve the sandboxed plugin iframe bootstrap HTML document with baked entry',
      tags: ['plugins'],
      operationId: 'getPluginRuntimeHostHtml',
      hide: true,
    },
    async (req, reply) => {
      const assetReply = reply as unknown as PluginAssetsReply;
      if (!isUiPluginsFlagEnabled(core)) {
        sendNotFound(assetReply);
        return;
      }
      const rawTargetPluginId = req.query.pluginId ?? req.query.plugin_id;
      if (rawTargetPluginId === undefined) {
        sendNotFound(assetReply);
        return;
      }
      const pluginId = normalizePluginId(rawTargetPluginId);
      if (!verifyPluginAssetTokenForPlugin(serverSecret, req.params.asset_token, pluginId)) {
        sendForbidden(assetReply);
        return;
      }
      const resolved = await resolveEnabledPluginForAssets(core, pluginId, serverVersion);
      if (resolved === undefined || resolved.info.manifest?.ui?.entryPath === undefined) {
        sendNotFound(assetReply);
        return;
      }
      const importMapPayload = await buildPluginImportMapPayload({
        pluginRoot: resolved.info.root,
        pluginId: resolved.info.id,
        assetToken: req.params.asset_token,
        entryPath: resolved.info.manifest.ui.entryPath,
        manifest: resolved.info.manifest,
        reqHeaders: req.headers,
        versionQuery:
          typeof req.query.v === 'string' && req.query.v.trim().length > 0
            ? `?v=${encodeURIComponent(req.query.v.trim())}`
            : '',
      });
      if (importMapPayload.kind === 'forbidden') {
        sendForbidden(assetReply);
        return;
      }
      if (importMapPayload.kind === 'not_found') {
        sendNotFound(assetReply);
        return;
      }
      const cspNonce = randomBytes(16).toString('base64url');
      const hostCsp = buildPluginAssetCsp(resolved.effectivePermissions, {
        scriptNonce: cspNonce,
        assetOriginPrefix: importMapPayload.assetOriginPrefix,
      });
      const html = renderPluginHostHtml({
        inlineCss: PLUGIN_KIMI_UI_CSS,
        inlineBridgeJs: PLUGIN_BRIDGE_JS,
        csp: hostCsp,
        cspNonce,
        pluginId: resolved.info.id,
        entrySrc: importMapPayload.entryUrl,
        importMapJson: importMapPayload.importMapJson,
        theme: req.query.theme,
      });
      const bytes = Buffer.from(html, 'utf8');
      assetReply
        .code(200)
        .header('Access-Control-Allow-Origin', '*')
        .header('Cross-Origin-Resource-Policy', 'cross-origin')
        .header('Cache-Control', 'no-store')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', hostCsp)
        .type('text/html; charset=utf-8')
        .header('Content-Length', String(bytes.byteLength))
        .send(bytes);
    },
  );
  app.get(
    hostHtmlRoute.path,
    hostHtmlRoute.options,
    hostHtmlRoute.handler as Parameters<PluginAssetsRouteHost['get']>[2],
  );

  const pluginFileRoute = defineRoute(
    {
      method: 'GET',
      path: '/plugin-assets/{asset_token}/{plugin_id}/*',
      params: pluginAssetWildcardParamSchema,
      rawResponse: {
        200: { type: 'string', format: 'binary' },
      },
      rawErrorStatus: true,
      description: 'Serve an isolated static asset from an enabled UI plugin with dynamic CSP',
      tags: ['plugins'],
      operationId: 'getPluginAsset',
      hide: true,
    },
    async (req, reply) => {
      const assetReply = reply as unknown as PluginAssetsReply;
      if (!isUiPluginsFlagEnabled(core)) {
        sendNotFound(assetReply);
        return;
      }
      const rawPluginId = req.params.plugin_id;
      if (rawPluginId === '_runtime') {
        sendNotFound(assetReply);
        return;
      }

      const pluginId = normalizePluginId(rawPluginId);
      if (!verifyPluginAssetTokenForPlugin(serverSecret, req.params.asset_token, pluginId)) {
        if (await isTokenBoundToAnyInstalledPlugin(core, serverSecret, req.params.asset_token)) {
          sendForbidden(assetReply);
        } else {
          sendNotFound(assetReply);
        }
        return;
      }

      const resolved = await resolveEnabledPluginForAssets(core, pluginId, serverVersion);
      if (resolved === undefined) {
        sendNotFound(assetReply);
        return;
      }
      const { info: pluginInfo, csp } = resolved;

      const rawRelative = req.params['*'] ?? '';
      if (rawRelative === '__kimi_host__.html') {
        if (pluginInfo.manifest?.ui?.entryPath === undefined) {
          sendNotFound(assetReply);
          return;
        }
        const html = renderPluginHostHtml({
          bridgeSrc: '../_runtime/bridge.js',
          cssSrc: '../_runtime/kimi-ui.css',
          pluginId: pluginInfo.id,
          entrySrc: `./${pluginInfo.manifest.ui.entryPath}`,
        });
        const bytes = Buffer.from(html, 'utf8');
        sendImmutableValidatedAsset({
          reqHeaders: req.headers,
          reply: assetReply,
          bytes,
          etag: sha256Etag(bytes),
          contentType: 'text/html; charset=utf-8',
          csp,
        });
        return;
      }

      const checked = await resolveSafePluginAssetPath(
        pluginInfo.root,
        rawRelative,
        pluginInfo.manifest,
      );
      if (checked.kind === 'forbidden') {
        sendForbidden(assetReply);
        return;
      }
      if (checked.kind === 'not_found') {
        sendNotFound(assetReply);
        return;
      }

      let bytes: Buffer;
      try {
        bytes = await readFile(checked.realPath);
      } catch {
        sendNotFound(assetReply);
        return;
      }

      const etag = sha256Etag(bytes);
      sendImmutableValidatedAsset({
        reqHeaders: req.headers,
        reply: assetReply,
        bytes,
        etag,
        contentType: pluginAssetMimeType(checked.realPath),
        csp,
      });
    },
  );
  app.get(
    pluginFileRoute.path,
    pluginFileRoute.options,
    pluginFileRoute.handler as Parameters<PluginAssetsRouteHost['get']>[2],
  );
}

function isUiPluginsFlagEnabled(core: Scope): boolean {
  return core.accessor.get(IFlagService).enabled(UI_PLUGINS_FLAG_ID);
}

async function isTokenBoundToAnyInstalledPlugin(
  core: Scope,
  serverSecret: string,
  candidateToken: string,
): Promise<boolean> {
  const list = await core.accessor.get(IPluginService).listPlugins().catch(() => []);
  for (const summary of list) {
    if (verifyPluginAssetTokenForPlugin(serverSecret, candidateToken, summary.id)) {
      return true;
    }
  }
  return false;
}

async function isRuntimeAssetAuthorized(
  core: Scope,
  serverSecret: string,
  candidateToken: string,
): Promise<boolean> {
  if (!isUiPluginsFlagEnabled(core)) return false;
  if (verifyPluginAssetToken(candidateToken, serverSecret)) return false;
  const list = await core.accessor.get(IPluginService).listPlugins().catch(() => []);
  for (const summary of list) {
    if (!summary.enabled || summary.state !== 'ok') continue;
    if (verifyPluginAssetTokenForPlugin(serverSecret, candidateToken, summary.id)) {
      return true;
    }
  }
  return false;
}

async function resolveEnabledPluginForAssets(
  core: Scope,
  pluginId: string,
  serverVersion: string,
): Promise<
  | {
      readonly info: PluginInfo;
      readonly effectivePermissions: PluginUiPermissions;
      readonly csp: string;
    }
  | undefined
> {
  let pluginInfo: PluginInfo;
  try {
    pluginInfo = await core.accessor.get(IPluginService).getPluginInfo({ id: pluginId });
  } catch {
    return undefined;
  }
  if (!pluginInfo.enabled || pluginInfo.state !== 'ok') return undefined;
  if (
    !checkPluginApiVersionCompatibility(pluginInfo.manifest?.apiVersion, serverVersion).compatible
  ) {
    return undefined;
  }
  const effective = await core.accessor
    .get(IPluginUiGovernanceService)
    .getEffectivePermissions(pluginInfo.id, pluginInfo.manifest?.ui);
  return {
    info: pluginInfo,
    effectivePermissions: effective,
    csp: buildPluginAssetCsp(effective),
  };
}

function normalizePluginRelativePosixPath(rawPath: string): string | undefined {
  const slashNormalized = rawPath.replaceAll('\\', '/').trim();
  const stripped = slashNormalized.startsWith('./') ? slashNormalized.slice(2) : slashNormalized;
  if (stripped.length === 0 || stripped.startsWith('/')) return undefined;
  const normalized = path.posix.normalize(stripped);
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    return undefined;
  }
  return normalized;
}

function firstHeaderToken(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const first = raw.split(',', 1)[0]?.trim();
  return first && first.length > 0 ? first : undefined;
}

function resolveRequestOrigin(headers: Record<string, unknown>): string | undefined {
  const rawProto = firstHeaderToken(headers['x-forwarded-proto'])?.toLowerCase();
  const proto = rawProto === 'https' ? 'https' : 'http';
  const rawHost = firstHeaderToken(headers['x-forwarded-host']) ?? firstHeaderToken(headers['host']);
  if (!rawHost || /[\s\x00-\x1f\x7f;,'"`\\*?#@/]/.test(rawHost)) return undefined;
  try {
    const parsed = new URL(`${proto}://${rawHost}`);
    if (parsed.username !== '' || parsed.password !== '' || parsed.pathname !== '/') {
      return undefined;
    }
    return parsed.origin;
  } catch {
    return undefined;
  }
}

function encodePosixRelativeAssetPath(relPath: string): string {
  return relPath.split('/').map(encodeURIComponent).join('/');
}

async function collectAllowedFrontendModulePaths(
  pluginRoot: string,
  entryRel: string,
  manifest?: PluginManifest,
): Promise<readonly string[]> {
  let realRoot: string;
  try {
    realRoot = await realpath(pluginRoot);
  } catch {
    return [entryRel];
  }
  const found = new Set<string>([entryRel]);
  const dirQueue: Array<{ readonly absDir: string; readonly relPrefix: string }> = [
    { absDir: realRoot, relPrefix: '' },
  ];

  while (dirQueue.length > 0 && found.size < MAX_IMPORTMAP_MODULE_FILES) {
    const current = dirQueue.shift()!;
    const entries = await readdir(current.absDir, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const dirent of entries) {
      if (found.size >= MAX_IMPORTMAP_MODULE_FILES) break;
      const name = dirent.name;
      if (!name || name.startsWith('.')) continue;
      if (current.relPrefix === '' && SKIPPED_IMPORTMAP_SCAN_TOP_DIRS.has(name.toLowerCase())) {
        continue;
      }
      if (name.toLowerCase() === 'node_modules') continue;
      const childRel = current.relPrefix ? `${current.relPrefix}/${name}` : name;
      if (dirent.isDirectory()) {
        dirQueue.push({ absDir: path.join(current.absDir, name), relPrefix: childRel });
        continue;
      }
      if (!FRONTEND_JS_MODULE_EXT_RE.test(name)) continue;
      const checked = await resolveSafePluginAssetDecodedPath(realRoot, childRel, manifest);
      if (checked.kind === 'ok') {
        found.add(childRel);
      }
    }
  }

  return [...found].toSorted((a, b) => a.localeCompare(b));
}

async function buildPluginImportMapPayload(input: {
  readonly pluginRoot: string;
  readonly pluginId: string;
  readonly assetToken: string;
  readonly entryPath: string;
  readonly manifest?: PluginManifest;
  readonly reqHeaders: Record<string, unknown>;
  readonly versionQuery: string;
}): Promise<
  | {
      readonly kind: 'ok';
      readonly entryUrl: string;
      readonly importMapJson: string;
      readonly assetOriginPrefix?: string;
    }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'not_found' }
> {
  const entryRel = normalizePluginRelativePosixPath(input.entryPath);
  if (entryRel === undefined) {
    return { kind: 'forbidden' };
  }
  const entryChecked = await resolveSafePluginAssetDecodedPath(
    input.pluginRoot,
    entryRel,
    input.manifest,
  );
  if (entryChecked.kind !== 'ok') {
    return entryChecked;
  }

  const moduleRelPaths = await collectAllowedFrontendModulePaths(
    input.pluginRoot,
    entryRel,
    input.manifest,
  );
  const requestOrigin = resolveRequestOrigin(input.reqHeaders);
  const assetOriginPrefix =
    requestOrigin !== undefined
      ? `${requestOrigin}/api/v1/plugin-assets/${encodeURIComponent(input.assetToken)}/`
      : undefined;
  const pluginBase =
    assetOriginPrefix !== undefined
      ? `${assetOriginPrefix}${encodeURIComponent(input.pluginId)}/`
      : `../${encodeURIComponent(input.pluginId)}/`;

  const entryUrl = `${pluginBase}${encodePosixRelativeAssetPath(entryRel)}${input.versionQuery}`;
  const imports: Record<string, string> = {
    'kimi-plugin-entry': entryUrl,
  };
  for (const modRel of moduleRelPaths) {
    const bareAssetUrl = `${pluginBase}${encodePosixRelativeAssetPath(modRel)}`;
    imports[bareAssetUrl] = `${bareAssetUrl}${input.versionQuery}`;
  }

  return {
    kind: 'ok',
    entryUrl,
    importMapJson: JSON.stringify({ imports }),
    ...(assetOriginPrefix !== undefined ? { assetOriginPrefix } : {}),
  };
}

async function resolveSafePluginAssetPath(
  pluginRoot: string,
  rawWildcard: string,
  manifest?: PluginManifest,
): Promise<
  | { readonly kind: 'ok'; readonly realPath: string }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'not_found' }
> {
  if (rawWildcard.length === 0 || rawWildcard.includes('\0')) {
    return { kind: 'not_found' };
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawWildcard);
  } catch {
    return { kind: 'forbidden' };
  }
  return resolveSafePluginAssetDecodedPath(pluginRoot, decoded, manifest);
}

async function resolveSafePluginAssetDecodedPath(
  pluginRoot: string,
  decoded: string,
  manifest?: PluginManifest,
): Promise<
  | { readonly kind: 'ok'; readonly realPath: string }
  | { readonly kind: 'forbidden' }
  | { readonly kind: 'not_found' }
> {
  if (decoded.length === 0) {
    return { kind: 'not_found' };
  }
  if (decoded.includes('\0')) {
    return { kind: 'forbidden' };
  }
  if (path.isAbsolute(decoded)) {
    return { kind: 'forbidden' };
  }
  const segments = decoded.split(/[/\\]+/).filter((seg) => seg.length > 0);
  if (segments.length === 0) {
    return { kind: 'not_found' };
  }
  if (segments.some((seg) => seg === '.' || seg === '..' || seg.startsWith('.'))) {
    return { kind: 'forbidden' };
  }
  if (segments.length === 1 && segments[0]!.toLowerCase() === 'kimi.plugin.json') {
    return { kind: 'forbidden' };
  }
  if (BLOCKED_BACKEND_TOP_DIRS.has(segments[0]!.toLowerCase())) {
    return { kind: 'forbidden' };
  }

  let realRoot: string;
  try {
    realRoot = await realpath(pluginRoot);
  } catch {
    return { kind: 'not_found' };
  }

  const candidate = path.resolve(realRoot, decoded);
  if (!isWithinRoot(candidate, realRoot) || candidate === realRoot) {
    return { kind: 'forbidden' };
  }

  let realCandidate: string;
  try {
    realCandidate = await realpath(candidate);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { kind: 'not_found' };
    }
    return { kind: 'not_found' };
  }

  if (!isWithinRoot(realCandidate, realRoot) || realCandidate === realRoot) {
    return { kind: 'forbidden' };
  }

  const relPosix = path.relative(realRoot, realCandidate).split(path.sep).join('/');
  const relParts = relPosix.split('/');
  if (
    relParts.some((part) => part.startsWith('.')) ||
    BLOCKED_BACKEND_TOP_DIRS.has(relParts[0]!.toLowerCase()) ||
    relPosix.toLowerCase() === 'kimi.plugin.json'
  ) {
    return { kind: 'forbidden' };
  }

  const browserEntryPath = manifest?.ui?.entryPath;
  const browserEntryDir =
    browserEntryPath !== undefined ? path.posix.dirname(browserEntryPath) : undefined;

  if (manifest?.backend !== undefined) {
    const realBackendEntry = await realpath(manifest.backend.resolvedEntry).catch(
      () => manifest.backend!.resolvedEntry,
    );
    if (isWithinRoot(realBackendEntry, realRoot)) {
      if (realCandidate === realBackendEntry) {
        return { kind: 'forbidden' };
      }
      const backendDir = path.dirname(realBackendEntry);
      const backendDirRel = path.relative(realRoot, backendDir).split(path.sep).join('/');
      if (
        backendDir !== realRoot &&
        backendDirRel !== browserEntryDir &&
        isWithinRoot(realCandidate, backendDir)
      ) {
        return { kind: 'forbidden' };
      }
    }
  }

  if (manifest?.mcpServers !== undefined) {
    for (const server of Object.values(manifest.mcpServers)) {
      if (server.transport === 'http' || server.transport === 'sse') continue;
      const blockedTargets = [server.command, server.cwd].filter(
        (item): item is string => typeof item === 'string' && path.isAbsolute(item),
      );
      for (const target of blockedTargets) {
        const realTarget = await realpath(target).catch(() => target);
        if (!isWithinRoot(realTarget, realRoot)) continue;
        const targetRel = path.relative(realRoot, realTarget).split(path.sep).join('/');
        if (targetRel === browserEntryPath || targetRel === browserEntryDir) continue;
        if (realCandidate === realTarget || isWithinRoot(realCandidate, realTarget)) {
          return { kind: 'forbidden' };
        }
      }
    }
  }

  const fileStat = await stat(realCandidate).catch(() => undefined);
  if (fileStat === undefined || !fileStat.isFile()) {
    return { kind: 'not_found' };
  }

  return { kind: 'ok', realPath: realCandidate };
}

function isWithinRoot(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function sendImmutableValidatedAsset(input: {
  readonly reqHeaders: Record<string, unknown>;
  readonly reply: PluginAssetsReply;
  readonly bytes: Buffer;
  readonly etag: string;
  readonly contentType: string;
  readonly csp: string;
}): void {
  const { reply, etag, csp } = input;
  reply
    .header('Access-Control-Allow-Origin', '*')
    .header('Cross-Origin-Resource-Policy', 'cross-origin')
    .header('Cache-Control', 'no-cache')
    .header('ETag', etag)
    .header('X-Content-Type-Options', 'nosniff')
    .header('Content-Security-Policy', csp);

  const ifNoneMatch = input.reqHeaders['if-none-match'];
  if (matchesIfNoneMatch(ifNoneMatch, etag)) {
    reply.code(304).send();
    return;
  }

  reply
    .code(200)
    .type(input.contentType)
    .header('Content-Length', String(input.bytes.byteLength))
    .send(input.bytes);
}

function matchesIfNoneMatch(headerValue: unknown, etag: string): boolean {
  if (typeof headerValue !== 'string' || headerValue.trim().length === 0) return false;
  const trimmed = headerValue.trim();
  if (trimmed === '*') return true;
  return trimmed
    .split(',')
    .map((token) => token.trim().replace(/^W\//, ''))
    .includes(etag);
}

function sendNotFound(reply: PluginAssetsReply): void {
  reply
    .code(404)
    .header('Cache-Control', 'no-store')
    .header('X-Content-Type-Options', 'nosniff')
    .type('text/plain; charset=utf-8')
    .send('Not found');
}

function sendForbidden(reply: PluginAssetsReply): void {
  reply
    .code(403)
    .header('Cache-Control', 'no-store')
    .header('X-Content-Type-Options', 'nosniff')
    .type('text/plain; charset=utf-8')
    .send('Forbidden');
}

function sha256Etag(bytes: Buffer): string {
  return `"${createHash('sha256').update(bytes).digest('hex')}"`;
}

function pluginAssetMimeType(filePath: string): string {
  switch (extname(filePath).toLowerCase()) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
    case '.map':
      return 'application/json; charset=utf-8';
    case '.wasm':
      return 'application/wasm';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    case '.avif':
      return 'image/avif';
    case '.ico':
      return 'image/x-icon';
    case '.woff':
      return 'font/woff';
    case '.woff2':
      return 'font/woff2';
    case '.ttf':
      return 'font/ttf';
    case '.otf':
      return 'font/otf';
    case '.txt':
      return 'text/plain; charset=utf-8';
    case '.md':
      return 'text/markdown; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}
