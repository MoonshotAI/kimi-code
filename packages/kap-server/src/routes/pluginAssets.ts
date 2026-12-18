import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path, { extname } from 'node:path';

import {
  buildPluginAssetCsp,
  IFlagService,
  IPluginService,
  IPluginUiGovernanceService,
  normalizePluginId,
  type Scope,
  UI_PLUGINS_FLAG_ID,
} from '@moonshot-ai/agent-core-v2';
import { z } from 'zod';

import { defineRoute } from '../middleware/defineRoute';
import {
  PLUGIN_BRIDGE_JS,
  renderPluginHostHtml,
} from '../services/plugins/pluginBridgeRuntime';

export function createPluginAssetToken(): string {
  return randomBytes(24).toString('base64url');
}

export function verifyPluginAssetToken(candidate: string, expected: string): boolean {
  if (candidate.length === 0 || expected.length === 0) return false;
  const left = Buffer.from(candidate, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  if (left.byteLength !== right.byteLength) return false;
  return timingSafeEqual(left, right);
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
});

const pluginAssetWildcardParamSchema = z.object({
  asset_token: z.string().min(1),
  plugin_id: z.string().min(1),
  '*': z.string().optional(),
});

const BRIDGE_JS_BYTES = Buffer.from(PLUGIN_BRIDGE_JS, 'utf8');
const BRIDGE_JS_ETAG = sha256Etag(BRIDGE_JS_BYTES);
const RUNTIME_HOST_HTML_BYTES = Buffer.from(renderPluginHostHtml('./bridge.js'), 'utf8');
const RUNTIME_HOST_HTML_ETAG = sha256Etag(RUNTIME_HOST_HTML_BYTES);
const SCOPED_HOST_HTML_BYTES = Buffer.from(renderPluginHostHtml('../_runtime/bridge.js'), 'utf8');
const SCOPED_HOST_HTML_ETAG = sha256Etag(SCOPED_HOST_HTML_BYTES);

export function registerPluginAssetRoutes(
  app: PluginAssetsRouteHost,
  core: Scope,
  assetToken: string,
): void {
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
    },
    async (req, reply) => {
      const assetReply = reply as unknown as PluginAssetsReply;
      if (!isAssetRouteEnabled(core, req.params.asset_token, assetToken)) {
        sendNotFound(assetReply);
        return;
      }
      sendImmutableValidatedAsset({
        reqHeaders: req.headers,
        reply: assetReply,
        bytes: BRIDGE_JS_BYTES,
        etag: BRIDGE_JS_ETAG,
        contentType: 'text/javascript; charset=utf-8',
        csp: buildPluginAssetCsp({}),
      });
    },
  );
  app.get(
    bridgeRoute.path,
    bridgeRoute.options,
    bridgeRoute.handler as Parameters<PluginAssetsRouteHost['get']>[2],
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
      description: 'Serve the sandboxed plugin iframe bootstrap HTML document',
      tags: ['plugins'],
      operationId: 'getPluginRuntimeHostHtml',
    },
    async (req, reply) => {
      const assetReply = reply as unknown as PluginAssetsReply;
      if (!isAssetRouteEnabled(core, req.params.asset_token, assetToken)) {
        sendNotFound(assetReply);
        return;
      }
      const targetPluginId = req.query.pluginId ?? req.query.plugin_id;
      let csp = buildPluginAssetCsp({});
      if (targetPluginId !== undefined) {
        const resolvedCsp = await resolveEnabledPluginCsp(core, targetPluginId);
        if (resolvedCsp === undefined) {
          sendNotFound(assetReply);
          return;
        }
        csp = resolvedCsp;
      }
      sendImmutableValidatedAsset({
        reqHeaders: req.headers,
        reply: assetReply,
        bytes: RUNTIME_HOST_HTML_BYTES,
        etag: RUNTIME_HOST_HTML_ETAG,
        contentType: 'text/html; charset=utf-8',
        csp,
      });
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
    },
    async (req, reply) => {
      const assetReply = reply as unknown as PluginAssetsReply;
      if (!isAssetRouteEnabled(core, req.params.asset_token, assetToken)) {
        sendNotFound(assetReply);
        return;
      }
      const rawPluginId = req.params.plugin_id;
      if (rawPluginId === '_runtime') {
        sendNotFound(assetReply);
        return;
      }

      const pluginId = normalizePluginId(rawPluginId);
      const plugins = core.accessor.get(IPluginService);
      let pluginInfo;
      try {
        pluginInfo = await plugins.getPluginInfo({ id: pluginId });
      } catch {
        sendNotFound(assetReply);
        return;
      }
      if (!pluginInfo.enabled || pluginInfo.state !== 'ok') {
        sendNotFound(assetReply);
        return;
      }

      const governance = core.accessor.get(IPluginUiGovernanceService);
      const effectivePermissions = await governance.getEffectivePermissions(
        pluginInfo.id,
        pluginInfo.manifest?.ui,
      );
      const csp = buildPluginAssetCsp(effectivePermissions);

      const rawRelative = req.params['*'] ?? '';
      if (rawRelative === '__kimi_host__.html') {
        sendImmutableValidatedAsset({
          reqHeaders: req.headers,
          reply: assetReply,
          bytes: SCOPED_HOST_HTML_BYTES,
          etag: SCOPED_HOST_HTML_ETAG,
          contentType: 'text/html; charset=utf-8',
          csp,
        });
        return;
      }

      const checked = await resolveSafePluginAssetPath(pluginInfo.root, rawRelative);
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

function isAssetRouteEnabled(core: Scope, candidateToken: string, expectedToken: string): boolean {
  const flags = core.accessor.get(IFlagService);
  if (!flags.enabled(UI_PLUGINS_FLAG_ID)) return false;
  return verifyPluginAssetToken(candidateToken, expectedToken);
}

async function resolveEnabledPluginCsp(core: Scope, rawPluginId: string): Promise<string | undefined> {
  const pluginId = normalizePluginId(rawPluginId);
  let pluginInfo;
  try {
    pluginInfo = await core.accessor.get(IPluginService).getPluginInfo({ id: pluginId });
  } catch {
    return undefined;
  }
  if (!pluginInfo.enabled || pluginInfo.state !== 'ok') return undefined;
  const effective = await core.accessor
    .get(IPluginUiGovernanceService)
    .getEffectivePermissions(pluginInfo.id, pluginInfo.manifest?.ui);
  return buildPluginAssetCsp(effective);
}

async function resolveSafePluginAssetPath(
  pluginRoot: string,
  rawWildcard: string,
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
  if (decoded.includes('\0')) {
    return { kind: 'forbidden' };
  }
  const segments = decoded.split(/[/\\]+/);
  if (segments.some((seg) => seg === '..')) {
    return { kind: 'forbidden' };
  }
  if (path.isAbsolute(decoded)) {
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
