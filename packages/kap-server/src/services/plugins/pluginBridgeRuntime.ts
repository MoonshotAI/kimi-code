export interface RenderPluginHostHtmlOptions {
  readonly bridgeSrc?: string;
  readonly inlineBridgeJs?: string;
  readonly cspNonce?: string;
  readonly cssSrc?: string;
  readonly inlineCss?: string;
  readonly pluginId?: string;
  readonly entrySrc?: string;
  readonly inlineEntryBase64?: string;
  readonly inlineEntryMime?: string;
  readonly allowEntrySrcFallback?: boolean;
  readonly inlineModuleMapJson?: string;
  readonly theme?: 'light' | 'dark';
}

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function escapeInlineStyleCss(css: string): string {
  return css.replace(/<\/(style)/gi, '<\\/$1');
}

function escapeInlineScriptJs(js: string): string {
  return js.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
}

function sanitizeBase64Payload(b64: string): string {
  return b64.replace(/[^A-Za-z0-9+/=_-]/g, '');
}

function escapeInlineJsonScript(jsonText: string): string {
  return jsonText
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026');
}

export function renderPluginHostHtml(
  optionsOrBridgeSrc: RenderPluginHostHtmlOptions | string = './bridge.js',
): string {
  const opts: RenderPluginHostHtmlOptions =
    typeof optionsOrBridgeSrc === 'string'
      ? { bridgeSrc: optionsOrBridgeSrc }
      : optionsOrBridgeSrc;
  const bridgeSrc = opts.bridgeSrc ?? './bridge.js';
  const cssSrc =
    opts.cssSrc ??
    (bridgeSrc.startsWith('../_runtime/') ? '../_runtime/kimi-ui.css' : './kimi-ui.css');
  const theme = opts.theme === 'dark' ? 'dark' : 'light';
  const pluginAttr =
    opts.pluginId !== undefined ? ` data-plugin-id="${escapeHtmlAttr(opts.pluginId)}"` : '';
  const entryAttr =
    opts.entrySrc !== undefined ? ` data-entry-src="${escapeHtmlAttr(opts.entrySrc)}"` : '';
  const stylesheetMarkup =
    opts.inlineCss !== undefined
      ? `<style id="kimi-plugin-ui-css">${escapeInlineStyleCss(opts.inlineCss)}</style>`
      : `<link rel="stylesheet" href="${escapeHtmlAttr(cssSrc)}" />`;
  const fallbackAttr = opts.allowEntrySrcFallback === true ? ' data-allow-src-fallback="true"' : '';
  const inlineEntryMarkup =
    opts.inlineEntryBase64 !== undefined
      ? `\n    <script id="kimi-plugin-entry-b64" type="application/octet-stream" data-mime="${escapeHtmlAttr(opts.inlineEntryMime ?? 'text/javascript')}"${fallbackAttr}>${sanitizeBase64Payload(opts.inlineEntryBase64)}</script>`
      : '';
  const inlineModulesMarkup =
    opts.inlineModuleMapJson !== undefined
      ? `\n    <script id="kimi-plugin-modules-json" type="application/json">${escapeInlineJsonScript(opts.inlineModuleMapJson)}</script>`
      : '';
  const nonceAttr =
    opts.cspNonce !== undefined ? ` nonce="${escapeHtmlAttr(opts.cspNonce)}"` : '';
  const bridgeScriptMarkup =
    opts.inlineBridgeJs !== undefined
      ? `<script type="module"${nonceAttr}>${escapeInlineScriptJs(opts.inlineBridgeJs)}</script>`
      : `<script type="module" src="${escapeHtmlAttr(bridgeSrc)}"></script>`;

  return `<!doctype html>
<html data-color-scheme="${theme}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    ${stylesheetMarkup}
    <style>
      html, body, #kimi-plugin-root {
        width: 100%;
        height: 100%;
        margin: 0;
        padding: 0;
        box-sizing: border-box;
      }
      #kimi-plugin-root > [data-kimi-slot] {
        width: 100%;
        height: 100%;
        box-sizing: border-box;
      }
      #kimi-plugin-root > [data-kimi-slot][hidden] {
        display: none !important;
      }
      html[data-kimi-view-mode="sessionCard"],
      html[data-kimi-view-mode="sessionCard"] body {
        height: auto;
        min-height: 0;
        background: transparent;
        overflow-x: hidden;
      }
      html[data-kimi-view-mode="sessionCard"] #kimi-plugin-root,
      html[data-kimi-view-mode="sessionCard"] #kimi-plugin-root > [data-kimi-slot] {
        height: auto;
        min-height: 0;
        background: transparent;
      }
    </style>
  </head>
  <body>
    <div id="kimi-plugin-root"${pluginAttr}${entryAttr}></div>${inlineEntryMarkup}${inlineModulesMarkup}
    ${bridgeScriptMarkup}
  </body>
</html>
`;
}

export const PLUGIN_HOST_HTML = renderPluginHostHtml({ bridgeSrc: './bridge.js' });

export const PLUGIN_BRIDGE_JS = `const SESSION_CARD_MAX_HEIGHT = 260;

function createMemoryStorageShim() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key) {
      const k = String(key);
      return store.has(k) ? store.get(k) : null;
    },
    key(index) {
      const idx = Number(index);
      if (!Number.isInteger(idx) || idx < 0) return null;
      return Array.from(store.keys())[idx] ?? null;
    },
    removeItem(key) {
      store.delete(String(key));
    },
    setItem(key, value) {
      store.set(String(key), String(value));
    },
  };
}

function installOpaqueOriginStorageShims() {
  if (typeof globalThis === 'undefined') return;
  for (const prop of ['localStorage', 'sessionStorage']) {
    let blocked = false;
    try {
      const candidate = globalThis[prop];
      if (!candidate) {
        blocked = true;
      } else {
        void candidate.length;
      }
    } catch {
      blocked = true;
    }
    if (blocked) {
      const shim = createMemoryStorageShim();
      try {
        Object.defineProperty(globalThis, prop, {
          configurable: true,
          enumerable: true,
          get() {
            return shim;
          },
        });
      } catch {}
    }
  }
}

installOpaqueOriginStorageShims();

function syncDocumentTheme(theme) {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const normalized = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-color-scheme', normalized);
}

function bytesToBase64(input) {
  const bytes = input instanceof Uint8Array
    ? input
    : input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : ArrayBuffer.isView(input)
        ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
        : new Uint8Array(0);
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    for (let j = 0; j < slice.byteLength; j += 1) {
      binary += String.fromCharCode(slice[j]);
    }
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  if (typeof b64 !== 'string' || b64.length === 0) return new Uint8Array(0);
  if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
    const buf = Buffer.from(b64, 'base64');
    const out = new Uint8Array(buf.byteLength);
    out.set(buf);
    return out;
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function createStandardAbortError(signal) {
  if (signal && signal.reason !== undefined) return signal.reason;
  if (typeof DOMException === 'function') return new DOMException('The operation was aborted.', 'AbortError');
  return Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
}

function readUserActivationFlag() {
  return typeof navigator !== 'undefined' && navigator?.userActivation ? Boolean(navigator.userActivation.isActive) : undefined;
}

function isBlobLike(v) {
  if (!v || typeof v !== 'object') return false;
  return (typeof Blob !== 'undefined' && v instanceof Blob) || (typeof v.size === 'number' && typeof v.type === 'string' && (typeof v.arrayBuffer === 'function' || typeof v.slice === 'function'));
}

async function readBlobToBytes(blob) {
  if (typeof blob.arrayBuffer === 'function') return new Uint8Array(await blob.arrayBuffer());
  if (typeof FileReader === 'function') {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result instanceof ArrayBuffer ? new Uint8Array(r.result) : new Uint8Array(0));
      r.onerror = () => reject(r.error || new Error('Failed to read Blob bytes'));
      r.readAsArrayBuffer(blob);
    });
  }
  if (typeof Response === 'function') return new Uint8Array(await new Response(blob).arrayBuffer());
  throw new TypeError('Cannot read Blob bytes in this runtime');
}

async function encodeSaveDataInput(data, explicitMime) {
  const mime = typeof explicitMime === 'string' && explicitMime.trim() ? explicitMime.trim() : '';
  if (typeof data === 'string') return { bytesBase64: bytesToBase64(new TextEncoder().encode(data)), mimeType: mime || 'text/plain;charset=utf-8' };
  if (isBlobLike(data)) return { bytesBase64: bytesToBase64(await readBlobToBytes(data)), mimeType: mime || data.type || 'application/octet-stream' };
  if (typeof ArrayBuffer !== 'undefined' && (data instanceof ArrayBuffer || ArrayBuffer.isView(data))) return { bytesBase64: bytesToBase64(data), mimeType: mime || 'application/octet-stream' };
  throw new TypeError('ctx.ui.saveFile data must be a string, Blob, ArrayBuffer, or ArrayBufferView');
}

const DATA_URL_BASE64_RE = /^data:([^;,]+)?(?:;charset=[^;,]+)?;base64,([\\s\\S]*)$/i;
const COMPOSER_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

async function normalizeComposerAttachmentItem(rawItem) {
  if (rawItem == null) throw new TypeError('Invalid composer image attachment');
  const isBuf = (v) => typeof ArrayBuffer !== 'undefined' && (v instanceof ArrayBuffer || ArrayBuffer.isView(v));
  let rawData = rawItem, explicitName, explicitMime;
  if (typeof rawItem === 'object' && !isBlobLike(rawItem) && !isBuf(rawItem)) {
    rawData = rawItem.data;
    if (typeof rawItem.name === 'string' && rawItem.name.trim()) explicitName = rawItem.name.trim();
    const m = typeof rawItem.mimeType === 'string' && rawItem.mimeType.trim() ? rawItem.mimeType : typeof rawItem.type === 'string' ? rawItem.type : '';
    if (m.trim()) explicitMime = m.trim();
  }
  let bytes, mimeType = explicitMime || 'image/png';
  if (typeof rawData === 'string') {
    const m = DATA_URL_BASE64_RE.exec(rawData.trim());
    if (m && !explicitMime && m[1]?.trim()) mimeType = m[1].trim();
    bytes = base64ToBytes((m ? m[2] : rawData.trim()).replace(/\\s+/g, ''));
  } else if (isBlobLike(rawData)) {
    if (!explicitMime && rawData.type) mimeType = rawData.type;
    if (!explicitName && typeof rawData.name === 'string' && rawData.name.trim()) explicitName = rawData.name.trim();
    bytes = await readBlobToBytes(rawData);
  } else if (isBuf(rawData)) {
    bytes = rawData;
  } else {
    throw new TypeError('Composer attachment data must be a Blob, ArrayBuffer, Uint8Array, or base64 data URL');
  }
  if (bytes.byteLength <= 0) throw new Error('Composer image attachment cannot be empty');
  if (bytes.byteLength > COMPOSER_ATTACHMENT_MAX_BYTES) throw new Error('Composer image attachment exceeds 10 MB limit');
  return { ...(explicitName ? { name: explicitName } : {}), mimeType, dataBase64: bytesToBase64(bytes) };
}

function toHybridDisposable(cleanup) {
  let disposed = false;
  const run = () => { if (!disposed) { disposed = true; cleanup(); } };
  run.dispose = run;
  return run;
}

function createNoopDisposable() {
  const noop = toHybridDisposable(() => {});
  noop.setTitle = () => Promise.resolve();
  return noop;
}

const DEFAULT_RPC_TIMEOUT_MS = 15000;
const WORKSPACE_IO_RPC_TIMEOUT_MS = 35000;
const WORKTREE_RPC_TIMEOUT_MS = 135000;
const READY_RETRY_INTERVAL_MS = 150;
const MAX_READY_RETRIES = 60;
const NO_DEFAULT_TIMEOUT_RPC_METHODS = new Set(['ui.pickFile', 'ui.saveFile', 'session.runPrompt', 'session.ask', 'session.sendPrompt', 'session.generateTitle', 'session.compact', 'mcp.callTool', 'net.fetch', 'backend.call', 'plugins.install', 'plugins.exportPackage']);
const WORKSPACE_IO_RPC_METHODS = new Set(['workspace.getGitStatus', 'workspace.listFiles', 'workspace.readText']);
const WORKTREE_RPC_METHODS = new Set(['workspace.createSession', 'workspace.removeWorktree', 'workspace.deleteSession', 'workspace.forkSession', 'session.fork']);
const resolveDefaultRpcTimeoutMs = (m) => (typeof m !== 'string' ? DEFAULT_RPC_TIMEOUT_MS : NO_DEFAULT_TIMEOUT_RPC_METHODS.has(m) ? 0 : WORKTREE_RPC_METHODS.has(m) ? WORKTREE_RPC_TIMEOUT_MS : WORKSPACE_IO_RPC_METHODS.has(m) ? WORKSPACE_IO_RPC_TIMEOUT_MS : DEFAULT_RPC_TIMEOUT_MS);
const splitRpcTimeout = (o) => {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return [{}, undefined];
  const { timeoutMs, ...rest } = o;
  return [rest, typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) ? { timeoutMs } : undefined];
};

function normalizeTitleSpecInput(rawTitle) {
  if (typeof rawTitle === 'string') return rawTitle;
  if (rawTitle && typeof rawTitle === 'object' && !Array.isArray(rawTitle)) {
    const out = {};
    for (const [k, v] of Object.entries(rawTitle)) if (typeof v === 'string') out[k] = v;
    return out;
  }
  return undefined;
}

function lookupLocaleVal(obj, rawKey) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  const pick = (v) => (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : v && typeof v === 'object' && typeof v.title === 'string' ? v.title : undefined);
  if (Object.hasOwn(obj, rawKey)) { const d = pick(obj[rawKey]); if (d !== undefined) return d; }
  const parts = String(rawKey).split('.');
  if (parts.length <= 1) return undefined;
  let cur = obj;
  for (const p of parts) { if (!cur || typeof cur !== 'object' || Array.isArray(cur) || !Object.hasOwn(cur, p)) return undefined; cur = cur[p]; }
  return pick(cur);
}

function translatePluginKey(localesMap, activeLocale, key, params, fallback) {
  const lookupKey = String(key ?? ''), hasParams = Boolean(params && typeof params === 'object' && !Array.isArray(params));
  const interp = (s) => (!hasParams ? String(s ?? '') : String(s ?? '').replace(/\\{([A-Za-z0-9_.-]+)\\}/g, (m, t) => (Object.hasOwn(params, t) && params[t] != null ? String(params[t]) : m)));
  const fb = typeof fallback === 'string' ? fallback : typeof params === 'string' && fallback === undefined ? params : undefined;
  if (localesMap && typeof localesMap === 'object') {
    const norm = String(activeLocale || '').trim().replace(/_/g, '-').toLowerCase(), prefix = norm.split('-')[0] || '';
    const entries = Object.entries(localesMap).filter(([, d]) => d && typeof d === 'object' && !Array.isArray(d)).map(([k, d]) => [String(k).trim().replace(/_/g, '-').toLowerCase(), d]);
    const ordered = [], seen = new Set(), push = (d) => { if (d && !seen.has(d)) { seen.add(d); ordered.push(d); } };
    for (const [k, d] of entries) if (k === norm) push(d);
    if (prefix) {
      for (const [k, d] of entries) if (k === prefix) push(d);
      for (const [, d] of entries.filter(([k]) => k.split('-')[0] === prefix).sort(([a], [b]) => a.localeCompare(b))) push(d);
    }
    for (const dict of ordered) {
      const found = lookupLocaleVal(dict, lookupKey) ?? (dict.messages && typeof dict.messages === 'object' ? lookupLocaleVal(dict.messages, lookupKey) : undefined);
      if (found !== undefined) return interp(found);
    }
  }
  return interp(fb !== undefined ? fb : lookupKey);
}

let nextSeq = 1;
function nextId(prefix) {
  const n = nextSeq++;
  return prefix + '_' + Date.now().toString(36) + '_' + n.toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

function resolveStorageScope(opts) {
  return opts && typeof opts === 'object' && opts.scope === 'workspace' ? 'workspace' : 'global';
}

function renderLegacySessionCardDom(container, data) {
  if (!container || typeof document === 'undefined') return;
  container.replaceChildren();
  if (!data || typeof data !== 'object') return;

  const wrap = document.createElement('div');
  wrap.style.display = 'flex';
  wrap.style.flexDirection = 'column';
  wrap.style.gap = '6px';
  wrap.style.fontSize = '12px';

  if (data.progress && typeof data.progress.ratio === 'number') {
    const track = document.createElement('div');
    track.style.height = '4px';
    track.style.borderRadius = '999px';
    track.style.overflow = 'hidden';
    track.style.background = 'var(--color-line)';
    const fill = document.createElement('div');
    const clamped = Math.min(1, Math.max(0, Number.isFinite(data.progress.ratio) ? data.progress.ratio : 0));
    fill.style.height = '100%';
    fill.style.width = Math.round(clamped * 100) + '%';
    fill.style.borderRadius = '999px';
    fill.style.background =
      data.progress.tone === 'danger'
        ? 'var(--color-danger)'
        : data.progress.tone === 'warning'
          ? 'var(--color-warning)'
          : 'var(--color-accent)';
    track.append(fill);
    wrap.append(track);
  }

  if (Array.isArray(data.rows)) {
    for (const row of data.rows) {
      if (!row || typeof row !== 'object') continue;
      const line = document.createElement('div');
      line.style.display = 'flex';
      line.style.alignItems = 'center';
      line.style.justifyContent = 'space-between';
      line.style.gap = '12px';
      line.style.minHeight = '20px';
      const label = document.createElement('span');
      label.style.color = 'var(--color-text-muted)';
      label.style.overflow = 'hidden';
      label.style.textOverflow = 'ellipsis';
      label.style.whiteSpace = 'nowrap';
      label.textContent = String(row.label ?? '');
      const val = document.createElement('span');
      val.style.fontVariantNumeric = 'tabular-nums';
      val.style.color =
        row.tone === 'success'
          ? 'var(--color-success)'
          : row.tone === 'warning'
            ? 'var(--color-warning)'
            : row.tone === 'danger'
              ? 'var(--color-danger)'
              : 'var(--color-text)';
      val.textContent = String(row.value ?? '');
      line.append(label, val);
      wrap.append(line);
    }
  }

  if (Array.isArray(data.toggles)) {
    for (const toggle of data.toggles) {
      if (!toggle || typeof toggle !== 'object') continue;
      const line = document.createElement('label');
      line.style.display = 'flex';
      line.style.alignItems = 'center';
      line.style.justifyContent = 'space-between';
      line.style.gap = '12px';
      line.style.minHeight = '22px';
      line.style.cursor = 'pointer';
      const text = document.createElement('span');
      text.style.color = 'var(--color-text-muted)';
      text.textContent = String(toggle.label ?? '');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = Boolean(toggle.checked);
      if (typeof toggle.onChange === 'function') {
        input.addEventListener('change', () => {
          void toggle.onChange(input.checked);
        });
      }
      line.append(text, input);
      wrap.append(line);
    }
  }

  if (typeof data.summary === 'string' && data.summary.trim().length > 0) {
    const p = document.createElement('p');
    p.style.margin = '0';
    p.style.color = 'var(--color-text-muted)';
    p.style.lineHeight = '1.5';
    p.textContent = data.summary;
    wrap.append(p);
  }

  if (Array.isArray(data.actions) && data.actions.length > 0) {
    const bar = document.createElement('div');
    bar.style.display = 'flex';
    bar.style.alignItems = 'center';
    bar.style.gap = '8px';
    bar.style.marginTop = '2px';
    for (const action of data.actions.slice(0, 3)) {
      if (!action || typeof action !== 'object') continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'kc-btn';
      btn.style.flex = '1 1 0';
      btn.textContent = String(action.label ?? '');
      if (typeof action.onClick === 'function') {
        btn.addEventListener('click', () => {
          void action.onClick();
        });
      }
      bar.append(btn);
    }
    wrap.append(bar);
  }

  container.append(wrap);
}

function normalizeFetchHeaders(rawHeaders) {
  const out = {};
  if (!rawHeaders) return out;
  if (typeof Headers !== 'undefined' && rawHeaders instanceof Headers) {
    rawHeaders.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(rawHeaders)) {
    for (const pair of rawHeaders) {
      if (Array.isArray(pair) && pair.length >= 2) {
        out[String(pair[0])] = String(pair[1]);
      }
    }
    return out;
  }
  if (typeof rawHeaders === 'object') {
    for (const [key, value] of Object.entries(rawHeaders)) {
      if (value !== undefined && value !== null) {
        out[key] = String(value);
      }
    }
  }
  return out;
}

async function normalizeNetFetchArgs(input, init = {}) {
  let url = '';
  let method = typeof init?.method === 'string' ? init.method : undefined;
  let headers = {};
  let body;
  let bodyBase64 = typeof init?.bodyBase64 === 'string' ? init.bodyBase64 : typeof init?.body_base64 === 'string' ? init.body_base64 : undefined;
  if (typeof Request !== 'undefined' && input instanceof Request) {
    url = input.url;
    if (!method) method = input.method;
    headers = normalizeFetchHeaders(input.headers);
    if (init?.headers) Object.assign(headers, normalizeFetchHeaders(init.headers));
    const upperMethod = (method || 'GET').toUpperCase();
    if (init?.body === undefined && bodyBase64 === undefined && upperMethod !== 'GET' && upperMethod !== 'HEAD') {
      try { const buf = await input.clone().arrayBuffer(); if (buf.byteLength > 0) bodyBase64 = bytesToBase64(new Uint8Array(buf)); } catch {}
    }
  } else {
    url = String(input ?? '');
    headers = normalizeFetchHeaders(init?.headers);
  }
  if (url && !url.includes('://') && typeof window !== 'undefined' && window.location?.href) {
    try { url = new URL(url, window.location.href).href; } catch {}
  }
  if (init?.body != null) {
    const rawBody = init.body, hasCt = () => Object.keys(headers).some((k) => k.toLowerCase() === 'content-type');
    if (typeof rawBody === 'string') { body = rawBody; bodyBase64 = undefined; }
    else if (typeof URLSearchParams !== 'undefined' && rawBody instanceof URLSearchParams) {
      body = rawBody.toString(); bodyBase64 = undefined;
      if (!hasCt()) headers['content-type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
    } else if (isBlobLike(rawBody)) {
      bodyBase64 = bytesToBase64(await readBlobToBytes(rawBody)); body = undefined;
      if (rawBody.type && !hasCt()) headers['content-type'] = rawBody.type;
    } else if (typeof ArrayBuffer !== 'undefined' && (rawBody instanceof ArrayBuffer || ArrayBuffer.isView(rawBody))) {
      bodyBase64 = bytesToBase64(rawBody); body = undefined;
    } else { body = String(rawBody); bodyBase64 = undefined; }
  }
  const rawRedirect = init?.redirect !== undefined ? init.redirect : typeof Request !== 'undefined' && input instanceof Request ? input.redirect : undefined;
  const redirect = rawRedirect === 'follow' || rawRedirect === 'manual' || rawRedirect === 'error' ? rawRedirect : undefined;
  const timeoutMs = typeof init?.timeoutMs === 'number' && Number.isFinite(init.timeoutMs) ? init.timeoutMs : undefined;
  return { url, ...(method !== undefined ? { method } : {}), headers, ...(body !== undefined ? { body } : {}), ...(bodyBase64 !== undefined ? { bodyBase64 } : {}), ...(timeoutMs !== undefined ? { timeoutMs } : {}), ...(redirect !== undefined ? { redirect } : {}) };
}

function isExternalHttpUrlForProxy(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return false;
  const trimmed = rawUrl.trim();
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('blob:') || lower.startsWith('data:')) return false;
  let resolved = trimmed;
  if (!resolved.includes('://') && typeof window !== 'undefined' && window.location?.href) {
    try {
      resolved = new URL(resolved, window.location.href).href;
    } catch {
      return false;
    }
  }
  let parsed;
  try {
    parsed = new URL(resolved);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.pathname.includes('/api/v1/plugin-assets/')) return false;
  return true;
}

export function createPluginFetch(
  ctx,
  origFetch = typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null,
) {
  return async function pluginFetch(input, init) {
    const rawUrl = typeof Request !== 'undefined' && input instanceof Request ? input.url : String(input ?? '');
    if (!isExternalHttpUrlForProxy(rawUrl)) {
      if (typeof origFetch !== 'function') {
        throw new TypeError('Failed to fetch');
      }
      return origFetch(input, init);
    }
    return ctx.net.fetch(input, init);
  };
}

const RUN_PROMPT_DEFAULT_TIMEOUT_MS = 300000;
const RUN_PROMPT_STREAM_TYPES = new Set(['message.delta', 'thinking.delta', 'tool.call', 'interaction.pending']);

function createRunPromptAbortError(signal) {
  const reason = signal ? signal.reason : undefined;
  if (reason instanceof Error && reason.name === 'AbortError') return reason;
  const err = new Error('ctx.session.runPrompt was aborted');
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  if (reason !== undefined) err.cause = reason;
  return err;
}

function createRunPromptTimeoutError(timeoutMs, sessionId) {
  const err = new Error(
    'ctx.session.runPrompt timed out after ' + timeoutMs + 'ms waiting for session "' + sessionId + '" to finish its turn',
  );
  err.name = 'TimeoutError';
  err.code = 'TIMEOUT';
  return err;
}

function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function turnIncludesPrompt(turn, promptId) {
  if (Array.isArray(turn.prompt_ids) && turn.prompt_ids.includes(promptId)) return true;
  const items = Array.isArray(turn.items) ? turn.items : [];
  return items.some(
    (item) =>
      item &&
      item.type === 'user_message' &&
      Array.isArray(item.prompt_ids) &&
      item.prompt_ids.includes(promptId),
  );
}

function pickRunPromptTurn(turns, promptId) {
  const candidates = (Array.isArray(turns) ? turns : [])
    .filter((turn) => turn && typeof turn === 'object' && turn.kind !== 'system')
    .slice()
    .sort((a, b) => (Number(a.ordinal) || 0) - (Number(b.ordinal) || 0));
  if (promptId) {
    for (let i = candidates.length - 1; i >= 0; i -= 1) {
      if (turnIncludesPrompt(candidates[i], promptId)) return candidates[i];
    }
    return null;
  }
  return candidates.length > 0 ? candidates[candidates.length - 1] : null;
}

function extractTurnText(turn) {
  const texts = [];
  const thoughts = [];
  const items = turn && Array.isArray(turn.items) ? turn.items : [];
  for (const item of items) {
    if (!item || typeof item.text !== 'string' || item.text.length === 0) continue;
    if (item.type === 'assistant_message') texts.push(item.text);
    else if (item.type === 'reasoning') thoughts.push(item.text);
  }
  return { text: texts.join('\\n\\n'), thinking: thoughts.join('\\n\\n') };
}

function toRunPromptStreamChunk(ev) {
  const data = ev.data && typeof ev.data === 'object' ? ev.data : {};
  const chunk = { type: ev.type };
  if (ev.type === 'message.delta' || ev.type === 'thinking.delta') {
    chunk.delta = typeof ev.delta === 'string' ? ev.delta : typeof data.delta === 'string' ? data.delta : '';
    chunk.fullText =
      typeof ev.fullText === 'string' ? ev.fullText : typeof data.fullText === 'string' ? data.fullText : '';
  } else if (ev.type === 'tool.call') {
    chunk.toolCallId = typeof data.toolCallId === 'string' ? data.toolCallId : ev.toolCallId;
    chunk.toolName = typeof data.toolName === 'string' ? data.toolName : ev.toolName;
    chunk.status = typeof data.status === 'string' ? data.status : ev.status;
  } else {
    chunk.interaction = ev.data ?? null;
  }
  return chunk;
}

export function createKimiBridge(port, initialEnv = {}, rootContainer = null) {
  const viewMode =
    initialEnv.viewMode === 'sessionCard'
      ? 'sessionCard'
      : initialEnv.viewMode === 'page'
        ? 'page'
        : 'primary';
  const targetCardId = typeof initialEnv.targetCardId === 'string' ? initialEnv.targetCardId : '';
  const targetPageId = typeof initialEnv.targetPageId === 'string' ? initialEnv.targetPageId : '';

  const pendingRpc = new Map();
  const eventListeners = new Map();
  const sessionEventSubs = new Set();
  const recentEventIds = new Set();
  const recentEventIdQueue = [];
  const pages = new Map();
  const marketplacePages = new Map();
  const panels = new Map();
  const sessionCards = new Map();
  const sessionCardHandles = new Map();
  const sessionCardActions = new Map();
  const sessionCardToggles = new Map();
  const tools = new Map();
  const hooks = new Map();
  const commands = new Map();
  const mentionSources = new Map();
  const activeMountCleanups = new Map();
  const viewSlots = new Map();
  const subscriptions = [];
  const pendingCardMountPromises = [];
  const watchedSessionCounts = new Map();
  let bridgeDisposed = false;

  let currentEnv = {
    pluginId: typeof initialEnv.pluginId === 'string' ? initialEnv.pluginId : '',
    version: typeof initialEnv.version === 'string' ? initialEnv.version : '0.0.0',
    hostVersion: typeof initialEnv.hostVersion === 'string' ? initialEnv.hostVersion : '0.0.0',
    sdkVersion: '1.0',
    theme: initialEnv.theme === 'dark' ? 'dark' : 'light',
    locale: typeof initialEnv.locale === 'string' ? initialEnv.locale : 'en',
    hostKind: initialEnv.hostKind === 'web' ? 'web' : 'desktop',
    uriScheme: initialEnv.uriScheme === 'kimi-code-canary' ? 'kimi-code-canary' : 'kimi-code',
  };

  let interfaceLocales = initialEnv.interfaceLocales && typeof initialEnv.interfaceLocales === 'object' && !Array.isArray(initialEnv.interfaceLocales) ? { ...initialEnv.interfaceLocales } : {};
  syncDocumentTheme(currentEnv.theme);
  let effectiveScopes = Array.isArray(initialEnv.effectiveScopes) ? [...initialEnv.effectiveScopes] : null;
  let declaredMarketplaceIds = Array.isArray(initialEnv.declaredMarketplaceIds) ? [...initialEnv.declaredMarketplaceIds] : null;
  let sessionEventsSubscribed = false, globalSessionSubCount = 0, pluginsChangesSubscribed = false;

  function rejectAllPendingRpc(reasonMessage, preserveSelfReload) {
    for (const [id, pending] of Array.from(pendingRpc.entries())) {
      if (preserveSelfReload && (pending.method === 'runtime.reload' || pending.method === 'plugins.reload')) continue;
      pendingRpc.delete(id);
      if (pending.timer !== null) clearTimeout(pending.timer);
      pending.reject(Object.assign(new Error(reasonMessage), { code: 'SANDBOX_DISPOSED' }));
    }
  }

  let bridgeDisposing = false;

  function disposeAllSubscriptions(permanentlyCloseBridge = false) {
    const prevDisposing = bridgeDisposing;
    bridgeDisposing = true;
    try {
      sessionEventSubs.clear();
      globalSessionSubCount = 0;
      while (subscriptions.length > 0) {
        const sub = subscriptions.pop();
        try { if (typeof sub === 'function') sub(); else if (sub && typeof sub.dispose === 'function') sub.dispose(); } catch {}
      }
      for (const key of new Set([...activeMountCleanups.keys(), ...viewSlots.keys()])) {
        const sep = key.indexOf(':');
        if (sep > 0) unmountRegisteredView(key.slice(0, sep), key.slice(sep + 1));
      }
      if (permanentlyCloseBridge) bridgeDisposed = true;
      rejectAllPendingRpc('Plugin sandbox disposed before RPC completed', !permanentlyCloseBridge);
    } finally {
      bridgeDisposing = prevDisposing;
    }
  }

  function addChannelListener(channel, cb) {
    let set = eventListeners.get(channel);
    if (!set) { set = new Set(); eventListeners.set(channel, set); }
    set.add(cb);
    return toHybridDisposable(() => set.delete(cb));
  }

  function emitChannel(channel, payload) {
    const set = eventListeners.get(channel);
    if (set) for (const cb of Array.from(set)) try { cb(payload); } catch {}
  }

  function isDuplicateEventId(eventId) {
    if (typeof eventId !== 'string' || !eventId) return false;
    if (recentEventIds.has(eventId)) return true;
    recentEventIds.add(eventId);
    recentEventIdQueue.push(eventId);
    if (recentEventIdQueue.length > 512) { const old = recentEventIdQueue.shift(); if (old !== undefined) recentEventIds.delete(old); }
    return false;
  }

  function emitSessionEvent(ev) {
    emitChannel('session.event', ev);
    if (sessionEventSubs.size === 0) return;
    const called = new Set();
    for (const entry of Array.from(sessionEventSubs)) {
      if ((entry.filterSessionId && ev?.sessionId && ev.sessionId !== entry.filterSessionId) || called.has(entry.cb)) continue;
      called.add(entry.cb);
      try { entry.cb(ev); } catch {}
    }
  }

  function rpc(method, params = {}, options) {
    if (bridgeDisposed) return Promise.reject(Object.assign(new Error('Plugin sandbox is disposed (cannot invoke "' + method + '")'), { code: 'SANDBOX_DISPOSED' }));
    const id = nextId('rpc');
    const timeoutMs = options && typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) ? options.timeoutMs : resolveDefaultRpcTimeoutMs(method);
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0 ? setTimeout(() => {
        if (pendingRpc.delete(id)) {
          try { port.postMessage({ type: 'rpc.cancel', id }); } catch {}
          reject(Object.assign(new Error('Bridge RPC "' + method + '" timed out after ' + timeoutMs + 'ms'), { name: 'TimeoutError', code: 'RPC_TIMEOUT' }));
        }
      }, timeoutMs) : null;
      pendingRpc.set(id, { resolve, reject, timer, method });
      try { port.postMessage({ type: 'rpc.request', id, method, params }); }
      catch (e) { pendingRpc.delete(id); if (timer !== null) clearTimeout(timer); reject(e instanceof Error ? e : new Error(String(e))); }
    });
  }

  function retainSessionWatch(sessionId, forceSubscribe) {
    const count = (watchedSessionCounts.get(sessionId) ?? 0) + 1;
    watchedSessionCounts.set(sessionId, count);
    if (count === 1 || forceSubscribe) {
      return rpc('session.subscribeEvents', { sessionId });
    }
    return Promise.resolve(null);
  }

  function releaseSessionWatch(sessionId) {
    const next = (watchedSessionCounts.get(sessionId) ?? 1) - 1;
    if (next <= 0) {
      watchedSessionCounts.delete(sessionId);
      void rpc('session.unsubscribeEvents', { sessionId }).catch(() => {});
    } else {
      watchedSessionCounts.set(sessionId, next);
    }
  }

  async function resolveRunPromptTurn(sessionId, promptId) {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const turns = await rpc('session.listTurns', { sessionId, limit: 2 });
      const turn = pickRunPromptTurn(turns, promptId);
      if (turn && turn.status !== 'running') {
        const extracted = extractTurnText(turn);
        return {
          sessionId,
          text: extracted.text,
          thinking: extracted.thinking,
          outcome: typeof turn.outcome === 'string' ? turn.outcome : 'completed',
          turn,
          ...(promptId ? { promptId } : {}),
        };
      }
      if (!turn && promptId) return null;
      await waitMs(150);
    }
    return null;
  }

  async function runPromptImpl(input) {
    const opts =
      typeof input === 'string'
        ? { prompt: input }
        : input && typeof input === 'object'
          ? input
          : null;
    if (!opts) {
      throw new TypeError('ctx.session.runPrompt requires a prompt string or an options object');
    }
    const promptText =
      typeof opts.prompt === 'string' ? opts.prompt : typeof opts.text === 'string' ? opts.text : '';
    if (!promptText.trim()) {
      throw new TypeError('ctx.session.runPrompt requires a non-empty prompt');
    }
    const onStream = typeof opts.onStream === 'function' ? opts.onStream : null;
    const signal =
      opts.signal && typeof opts.signal === 'object' && typeof opts.signal.addEventListener === 'function'
        ? opts.signal
        : null;
    const navigateToChat = opts.navigateToChat === true;
    const timeoutMs =
      typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
        ? opts.timeoutMs
        : RUN_PROMPT_DEFAULT_TIMEOUT_MS;
    if (signal && signal.aborted) throw createRunPromptAbortError(signal);

    let sessionId = typeof opts.sessionId === 'string' ? opts.sessionId.trim() : '';
    if (!sessionId) {
      const hidden = opts.hidden !== false;
      const hasWorktree = Boolean(opts.worktree && typeof opts.worktree === 'object');
      const tools =
        opts.tools === 'none' || opts.tools === 'default'
          ? opts.tools
          : hidden && !hasWorktree
            ? 'none'
            : undefined;
      const createPayload = { hidden };
      if (tools) createPayload.tools = tools;
      for (const key of ['title', 'workspaceId', 'model', 'agentProfileId']) {
        if (typeof opts[key] === 'string' && opts[key].trim().length > 0) createPayload[key] = opts[key];
      }
      if (opts.permissionMode === 'manual' || opts.permissionMode === 'auto') {
        createPayload.permissionMode = opts.permissionMode;
      }
      if (hasWorktree) {
        createPayload.worktree =
          typeof opts.worktree.sourceBranch === 'string' ? { sourceBranch: opts.worktree.sourceBranch } : {};
      }
      const created = await rpc('workspace.createSession', createPayload);
      sessionId = created && typeof created.id === 'string' ? created.id : '';
      if (!sessionId) throw new Error('ctx.session.runPrompt could not create a session');
      if (signal && signal.aborted) throw createRunPromptAbortError(signal);
    }

    let promptId = '';
    let sent = false;
    let settled = false;
    let checking = false;
    let recheck = false;
    let endSeenBeforeSend = false;
    let watching = false;
    let timer = null;
    let abortListener = null;
    let streamSub = null;
    let resolveRun;
    let rejectRun;
    const done = new Promise((resolve, reject) => {
      resolveRun = resolve;
      rejectRun = reject;
    });

    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (abortListener && signal) {
        signal.removeEventListener('abort', abortListener);
        abortListener = null;
      }
      if (streamSub) {
        streamSub.dispose();
        streamSub = null;
      }
      if (watching) {
        watching = false;
        releaseSessionWatch(sessionId);
      }
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectRun(err);
    };
    const succeed = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveRun(value);
    };
    const checkTurnEnd = async () => {
      if (settled) return;
      if (checking) {
        recheck = true;
        return;
      }
      checking = true;
      try {
        do {
          recheck = false;
          const result = await resolveRunPromptTurn(sessionId, promptId);
          if (result) {
            succeed(result);
            return;
          }
        } while (recheck && !settled);
      } catch (err) {
        fail(err);
      } finally {
        checking = false;
      }
    };

    streamSub = addChannelListener('session.event', (ev) => {
      if (settled || !ev || ev.sessionId !== sessionId) return;
      if (ev.type === 'turn.end') {
        if (!sent) {
          endSeenBeforeSend = true;
          return;
        }
        void checkTurnEnd();
        return;
      }
      if (!onStream || !RUN_PROMPT_STREAM_TYPES.has(ev.type)) return;
      if (typeof ev.agentId === 'string' && ev.agentId !== 'main') return;
      try {
        onStream(toRunPromptStreamChunk(ev));
      } catch {}
    });
    watching = true;

    if (signal) {
      abortListener = () => {
        if (settled) return;
        if (opts.cancelOnAbort !== false) {
          void rpc('session.cancel', { sessionId }).catch(() => {});
        }
        fail(createRunPromptAbortError(signal));
      };
      signal.addEventListener('abort', abortListener, { once: true });
    }
    timer = setTimeout(() => {
      fail(createRunPromptTimeoutError(timeoutMs, sessionId));
    }, timeoutMs);

    try {
      await retainSessionWatch(sessionId, true);
      if (settled) return await done;
      const sendResult = await rpc('session.sendPrompt', {
        sessionId,
        text: promptText,
        background: !navigateToChat,
        navigateToChat,
      });
      promptId = sendResult && typeof sendResult.promptId === 'string' ? sendResult.promptId : '';
      sent = true;
      if (endSeenBeforeSend) void checkTurnEnd();
    } catch (err) {
      fail(err);
    }
    return done;
  }

  function canUseDomChildSlots(c) {
    return Boolean(c && typeof c.appendChild === 'function' && (c.ownerDocument || (typeof document !== 'undefined' ? document : null))?.createElement);
  }
  const clearEl = (el) => { if (!el) return; if (typeof el.replaceChildren === 'function') el.replaceChildren(); else el.innerHTML = ''; };
  const getRoot = (t) => t ?? rootContainer ?? (typeof document !== 'undefined' ? document.getElementById('kimi-plugin-root') : null);

  async function mountRegisteredView(viewKind, viewId, targetContainer, mountArgs) {
    const key = viewKind + ':' + viewId;
    const store = viewKind === 'panel' ? panels : viewKind === 'sessionCard' ? sessionCards : viewKind === 'marketplacePage' ? marketplacePages : pages;
    const def = store.get(viewId) ?? (viewKind === 'marketplacePage' ? pages.get(viewId) : undefined), container = getRoot(targetContainer);
    if (!def || !container) return false;
    const hasParams = mountArgs?.hasParams === true, paramsVal = hasParams ? mountArgs.params : undefined, useDomSlots = canUseDomChildSlots(container);
    for (const [otherKey, other] of viewSlots.entries()) {
      if (otherKey === key || !other.mounted) continue;
      if (other.isDomSlot && other.el) { other.el.hidden = true; other.el.style.display = 'none'; }
      else if (!other.isDomSlot && other.visible) { other.savedHtml = container.innerHTML; other.visible = false; }
    }
    const existing = viewSlots.get(key);
    if (existing?.mounted && mountArgs?.remount !== true && viewKind === 'panel' && def.keepAlive === true) {
      if (existing.isDomSlot && existing.el) { existing.el.hidden = false; existing.el.style.display = ''; }
      else if (existing.savedHtml !== undefined) container.innerHTML = existing.savedHtml;
      existing.visible = true;
      if (hasParams && typeof def.onParams === 'function') await def.onParams(paramsVal);
      return true;
    }
    const prevCleanup = existing?.cleanup ?? activeMountCleanups.get(key);
    if (typeof prevCleanup === 'function') try { prevCleanup(); } catch {}
    activeMountCleanups.delete(key);
    let slotEl = container;
    if (useDomSlots) {
      if (existing?.isDomSlot && existing.el) { slotEl = existing.el; clearEl(slotEl); }
      else { slotEl = (container.ownerDocument || document).createElement('div'); slotEl.setAttribute('data-kimi-slot', key); container.appendChild(slotEl); }
      slotEl.hidden = false; slotEl.style.display = '';
    } else clearEl(slotEl);
    const fn = typeof def.mount === 'function' ? def.mount : def.render;
    if (typeof def.html === 'string' && typeof fn !== 'function') {
      slotEl.innerHTML = def.html;
      const cleanupFn = () => clearEl(slotEl);
      viewSlots.set(key, { el: slotEl, mounted: true, visible: true, cleanup: cleanupFn, savedHtml: undefined, isDomSlot: useDomSlots });
      activeMountCleanups.set(key, cleanupFn);
      return true;
    }
    if (typeof fn !== 'function') return false;
    const rawCleanup = viewKind === 'sessionCard' || (viewKind === 'panel' && hasParams) ? await fn(slotEl, viewKind === 'sessionCard' ? sessionCardHandles.get(viewId) : paramsVal) : await fn(slotEl);
    const cleanupFn = typeof rawCleanup === 'function' ? rawCleanup : rawCleanup && typeof rawCleanup.dispose === 'function' ? () => rawCleanup.dispose() : null;
    viewSlots.set(key, { el: slotEl, mounted: true, visible: true, cleanup: cleanupFn, savedHtml: undefined, isDomSlot: useDomSlots });
    if (cleanupFn) activeMountCleanups.set(key, cleanupFn);
    return true;
  }

  function hideRegisteredView(viewKind, viewId) {
    const slot = viewSlots.get(viewKind + ':' + viewId);
    if (!slot?.mounted) return true;
    if (slot.isDomSlot && slot.el) { slot.el.hidden = true; slot.el.style.display = 'none'; }
    else { const c = getRoot(); if (c && slot.visible) { slot.savedHtml = c.innerHTML; clearEl(c); } }
    slot.visible = false;
    return true;
  }

  async function deliverPanelParams(viewId, paramsVal) {
    const def = panels.get(viewId);
    if (!def || typeof def.onParams !== 'function') return false;
    await def.onParams(paramsVal);
    return true;
  }

  function unmountRegisteredView(viewKind, viewId) {
    const key = viewKind + ':' + viewId, slot = viewSlots.get(key);
    viewSlots.delete(key);
    const cleanup = slot?.cleanup ?? activeMountCleanups.get(key);
    activeMountCleanups.delete(key);
    if (typeof cleanup === 'function') try { cleanup(); } catch {}
    if (slot?.isDomSlot && slot.el) { if (typeof slot.el.remove === 'function') slot.el.remove(); else slot.el.parentNode?.removeChild(slot.el); }
    else { const c = getRoot(); if (c && (!slot || slot.visible)) clearEl(c); }
    return true;
  }

  const resolveCallbackViewKind = (a) => (a?.viewKind === 'panel' || a?.viewKind === 'sessionCard' || a?.viewKind === 'marketplacePage' ? a.viewKind : 'page');

  async function dispatchCallback(msg) {
    const { kind, targetId, args, context } = msg;
    switch (kind) {
      case 'sandbox.dispose': {
        disposeAllSubscriptions();
        return null;
      }
      case 'tool.execute': {
        const tool = tools.get(targetId);
        if (!tool || typeof tool.execute !== 'function') {
          throw new Error('Tool not registered: ' + targetId);
        }
        return await tool.execute(args ?? {}, context ?? {});
      }
      case 'tool.present': {
        const tool = tools.get(targetId);
        if (!tool) return null;
        let label;
        let summary;
        if (typeof tool.title === 'function') {
          const t = await tool.title(args ?? {});
          if (typeof t === 'string' && t.trim().length > 0) {
            label = t.trim();
          }
        }
        if (typeof tool.present === 'function') {
          const p = await tool.present(args ?? {});
          if (p && typeof p === 'object') {
            if (!label && typeof p.label === 'string' && p.label.trim().length > 0) {
              label = p.label.trim();
            }
            if (typeof p.summary === 'string') summary = p.summary;
          }
        }
        return label || summary ? { label, summary } : null;
      }
      case 'hook.invoke': {
        const hook = hooks.get(targetId);
        if (!hook || typeof hook.fn !== 'function') {
          return null;
        }
        return await hook.fn(args ?? {});
      }
      case 'command.run': {
        const cmd = commands.get(targetId);
        if (!cmd || typeof cmd.run !== 'function') {
          throw new Error('Command not registered: ' + targetId);
        }
        await cmd.run(typeof args?.argsText === 'string' ? args.argsText : '');
        return null;
      }
      case 'mention.search': {
        const src = mentionSources.get(targetId);
        if (!src || typeof src.search !== 'function') {
          return [];
        }
        return await src.search(typeof args?.query === 'string' ? args.query : '');
      }
      case 'mention.resolveContext': {
        const src = mentionSources.get(targetId);
        if (!src) return '';
        const fn = typeof src.resolve === 'function' ? src.resolve : src.resolveContext;
        if (typeof fn !== 'function') return '';
        const resolved = await fn(typeof args?.id === 'string' ? args.id : '', args?.item);
        if (typeof resolved === 'string') return resolved;
        if (resolved && typeof resolved === 'object' && typeof resolved.content === 'string') {
          return resolved.content;
        }
        return '';
      }
      case 'sessionCard.action': {
        const handler = sessionCardActions.get(targetId);
        if (typeof handler === 'function') {
          await handler();
        }
        return null;
      }
      case 'sessionCard.toggle': {
        const handler = sessionCardToggles.get(targetId);
        if (typeof handler === 'function') {
          await handler(Boolean(args?.checked));
        }
        return null;
      }
      case 'ui.mount': {
        return await mountRegisteredView(resolveCallbackViewKind(args), targetId, undefined, args);
      }
      case 'ui.hide': {
        return hideRegisteredView(resolveCallbackViewKind(args), targetId);
      }
      case 'ui.panelParams': {
        return await deliverPanelParams(targetId, args?.params);
      }
      case 'ui.unmount': {
        return unmountRegisteredView(resolveCallbackViewKind(args), targetId);
      }
      default:
        throw new Error('Unsupported callback kind: ' + String(kind));
    }
  }

  port.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'rpc.response') {
      const pending = pendingRpc.get(msg.id);
      if (!pending) return;
      pendingRpc.delete(msg.id);
      if (pending.timer !== null) clearTimeout(pending.timer);
      if (msg.ok) {
        pending.resolve(msg.result);
      } else {
        const err = new Error(msg.error?.message ?? 'Bridge RPC failed');
        if (msg.error?.code !== undefined) err.code = msg.error.code;
        pending.reject(err);
      }
      return;
    }

    if (msg.type === 'event') {
      if (isDuplicateEventId(msg.eventId)) return;
      if (msg.channel === 'env.change' && msg.payload && typeof msg.payload === 'object') {
        const prevLocale = currentEnv.locale;
        currentEnv = {
          ...currentEnv,
          pluginId: typeof msg.payload.pluginId === 'string' ? msg.payload.pluginId : currentEnv.pluginId,
          version: typeof msg.payload.version === 'string' ? msg.payload.version : currentEnv.version,
          hostVersion: typeof msg.payload.hostVersion === 'string' ? msg.payload.hostVersion : currentEnv.hostVersion,
          theme: msg.payload.theme === 'dark' ? 'dark' : msg.payload.theme === 'light' ? 'light' : currentEnv.theme,
          locale: typeof msg.payload.locale === 'string' ? msg.payload.locale : currentEnv.locale,
          hostKind: msg.payload.hostKind === 'web' ? 'web' : msg.payload.hostKind === 'desktop' ? 'desktop' : currentEnv.hostKind,
          uriScheme: msg.payload.uriScheme === 'kimi-code-canary' ? 'kimi-code-canary' : msg.payload.uriScheme === 'kimi-code' ? 'kimi-code' : currentEnv.uriScheme,
        };
        if (
          msg.payload.interfaceLocales &&
          typeof msg.payload.interfaceLocales === 'object' &&
          !Array.isArray(msg.payload.interfaceLocales)
        ) {
          interfaceLocales = { ...msg.payload.interfaceLocales };
        }
        if (Array.isArray(msg.payload.effectiveScopes)) {
          effectiveScopes = [...msg.payload.effectiveScopes];
        }
        if (Array.isArray(msg.payload.declaredMarketplaceIds)) {
          declaredMarketplaceIds = [...msg.payload.declaredMarketplaceIds];
        }
        syncDocumentTheme(currentEnv.theme);
        emitChannel('env.change', { ...currentEnv });
        if (currentEnv.locale !== prevLocale) {
          emitChannel('i18n.change', currentEnv.locale);
        }
        return;
      }
      if (msg.channel === 'permissions.change' && msg.payload && typeof msg.payload === 'object') {
        if (Array.isArray(msg.payload.effectiveScopes)) {
          effectiveScopes = [...msg.payload.effectiveScopes];
        }
        if (Array.isArray(msg.payload.declaredMarketplaceIds)) {
          declaredMarketplaceIds = [...msg.payload.declaredMarketplaceIds];
        }
        return;
      }
      if (msg.channel === 'session.event') {
        emitSessionEvent(msg.payload);
        return;
      }
      emitChannel(msg.channel, msg.payload);
      return;
    }

    if (msg.type === 'callback.invoke') {
      const callId = msg.id;
      Promise.resolve()
        .then(() => dispatchCallback(msg))
        .then(
          (result) => {
            port.postMessage({ type: 'callback.result', id: callId, ok: true, result });
          },
          (error) => {
            port.postMessage({
              type: 'callback.result',
              id: callId,
              ok: false,
              error: { message: error instanceof Error ? error.message : String(error) },
            });
          },
        );
    }
  });

  if (typeof port.start === 'function') {
    port.start();
  }

  const storageApi = {
    get(key, opts) {
      return rpc('storage.get', { key, scope: resolveStorageScope(opts) });
    },
    set(key, value, opts) {
      return rpc('storage.set', { key, value, scope: resolveStorageScope(opts) }).then(() => undefined);
    },
    delete(key, opts) {
      return rpc('storage.delete', { key, scope: resolveStorageScope(opts) }).then(() => undefined);
    },
    remove(key, opts) { return rpc('storage.delete', { key, scope: resolveStorageScope(opts) }).then(() => undefined); },
    clear(opts) { return rpc('storage.clear', { scope: resolveStorageScope(opts) }).then(() => undefined); },
    keys(opts) { return rpc('storage.listKeys', { scope: resolveStorageScope(opts) }); },
    onChange(scopeOrListener, maybeListener) {
      if (typeof scopeOrListener === 'function') return addChannelListener('storage.changed', scopeOrListener);
      const filterScope = scopeOrListener === 'global' || scopeOrListener === 'workspace' ? scopeOrListener : scopeOrListener && typeof scopeOrListener === 'object' ? resolveStorageScope(scopeOrListener) : null;
      if (!filterScope || typeof maybeListener !== 'function') throw new TypeError('ctx.storage.onChange requires a listener function');
      return addChannelListener('storage.changed', (ev) => { if (ev?.scope === filterScope) maybeListener(ev); });
    },
  };

  const fsApi = {
    readText(filePath, opts) {
      return rpc('fs.readText', { path: filePath, scope: resolveStorageScope(opts) });
    },
    writeText(filePath, content, opts) {
      return rpc('fs.writeText', {
        path: filePath,
        content: String(content ?? ''),
        scope: resolveStorageScope(opts),
      }).then(() => undefined);
    },
    async readBytes(filePath, opts) {
      const b64 = await rpc('fs.readBytes', { path: filePath, scope: resolveStorageScope(opts) });
      return base64ToBytes(b64);
    },
    writeBytes(filePath, data, opts) {
      return rpc('fs.writeBytes', {
        path: filePath,
        base64: bytesToBase64(data),
        scope: resolveStorageScope(opts),
      }).then(() => undefined);
    },
    list(dirOrOpts = '', maybeOpts) {
      if (dirOrOpts && typeof dirOrOpts === 'object' && !Array.isArray(dirOrOpts)) {
        return rpc('fs.list', { path: '', scope: resolveStorageScope(dirOrOpts) });
      }
      return rpc('fs.list', {
        path: typeof dirOrOpts === 'string' ? dirOrOpts : '',
        scope: resolveStorageScope(maybeOpts),
      });
    },
    delete(targetPath, opts = {}) {
      return rpc('fs.delete', {
        path: targetPath,
        recursive: opts?.recursive === true,
        scope: resolveStorageScope(opts),
      }).then(() => undefined);
    },
  };

  function registerMentionImpl(def) {
    if (viewMode !== 'primary') {
      return createNoopDisposable();
    }
    mentionSources.set(def.id, def);
    void rpc('composer.registerMentionSource', {
      id: def.id,
      title: def.title,
      icon: def.icon,
    }).catch(() => {});
    return {
      dispose() {
        if (mentionSources.get(def.id) === def) {
          mentionSources.delete(def.id);
          void rpc('composer.unregisterMentionSource', { id: def.id }).catch(() => {});
        }
      },
    };
  }

  function onDeepLinkImpl(cb) {
    return addChannelListener('runtime.deepLink', cb);
  }

  function openExternalImpl(url) {
    return rpc('runtime.openExternal', { url }).then(() => undefined);
  }

  const pickSignal = (s) => (s && typeof s === 'object' && ('aborted' in s || typeof s.addEventListener === 'function') ? s : undefined);
  async function rpcAbortable(method, payload, signal, abortMethod, abortPayload, rpcOpts) {
    if (signal?.aborted) throw createStandardAbortError(signal);
    if (!signal || typeof signal.addEventListener !== 'function') return rpc(method, payload, rpcOpts);
    let onAbort = null, aborted = false;
    const p = rpc(method, payload, rpcOpts);
    void p.catch(() => {});
    const abortP = new Promise((_, reject) => {
      onAbort = () => { if (!aborted) { aborted = true; void rpc(abortMethod, abortPayload).catch(() => {}); reject(createStandardAbortError(signal)); } };
      if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true });
    });
    try { return await Promise.race([p, abortP]); }
    finally { if (onAbort && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', onAbort); }
  }
  const attachSetTitle = (target, viewKind, id, store) => {
    target.setTitle = (newTitle) => {
      if (store) { const cur = store.get(id); if (cur) store.set(id, { ...cur, title: newTitle }); }
      return rpc('ui.setViewTitle', { viewKind, id, title: normalizeTitleSpecInput(newTitle) }).then(() => undefined, () => undefined);
    };
    return target;
  };
  const titleProp = (t) => (typeof t === 'string' ? (t.trim() ? { title: t } : {}) : t !== undefined ? { title: t } : {});

  const i18nApi = Object.freeze({
    get locale() { return currentEnv.locale; },
    t(key, params, fallback) { return translatePluginKey(interfaceLocales, currentEnv.locale, key, params, fallback); },
    onChange(listener) {
      if (typeof listener !== 'function') throw new TypeError('ctx.i18n.onChange requires a listener function');
      return addChannelListener('i18n.change', listener);
    },
  });

  function shouldPreserveExistingMount(viewKind, id, prevDef, nextDef) {
    if (!prevDef || !nextDef || prevDef.url !== nextDef.url || prevDef.html !== nextDef.html) return false;
    const prevFn = prevDef.mount ?? prevDef.render, nextFn = nextDef.mount ?? nextDef.render;
    if (Boolean(prevFn) !== Boolean(nextFn)) return false;
    if (prevFn === nextFn) return true;
    const key = viewKind + ':' + id;
    const mpKey = viewKind === 'page' && !marketplacePages.has(id) ? 'marketplacePage:' + id : '';
    const isMounted =
      Boolean(viewSlots.get(key)?.mounted || activeMountCleanups.has(key)) ||
      Boolean(mpKey && (viewSlots.get(mpKey)?.mounted || activeMountCleanups.has(mpKey)));
    return isMounted && JSON.stringify(normalizeTitleSpecInput(prevDef.title)) !== JSON.stringify(normalizeTitleSpecInput(nextDef.title));
  }

  const ctx = {
    get pluginId() {
      return currentEnv.pluginId;
    },
    get version() {
      return currentEnv.version;
    },
    get hostVersion() {
      return currentEnv.hostVersion;
    },
    sdkVersion: '1.0',
    subscriptions,
    i18n: i18nApi,
    env: {
      get() {
        return { ...currentEnv };
      },
      get pluginId() {
        return currentEnv.pluginId;
      },
      get version() {
        return currentEnv.version;
      },
      get hostVersion() {
        return currentEnv.hostVersion;
      },
      get sdkVersion() {
        return '1.0';
      },
      get theme() {
        return currentEnv.theme;
      },
      get locale() {
        return currentEnv.locale;
      },
      get hostKind() {
        return currentEnv.hostKind;
      },
      get uriScheme() {
        return currentEnv.uriScheme;
      },
      onChange(cb) {
        return addChannelListener('env.change', cb);
      },
    },
    storage: storageApi,
    fs: fsApi,
    settings: {
      get() {
        return rpc('settings.get', {});
      },
      set(patchOrKey, maybeValue) {
        if (patchOrKey && typeof patchOrKey === 'object' && !Array.isArray(patchOrKey)) {
          return rpc('settings.set', { values: patchOrKey }).then(() => undefined);
        }
        return rpc('settings.set', { key: patchOrKey, value: maybeValue }).then(() => undefined);
      },
      onChange(cb) {
        return addChannelListener('settings.change', cb);
      },
    },
    onDeepLink: onDeepLinkImpl,
    openExternal: openExternalImpl,
    runtime: {
      onDeepLink: onDeepLinkImpl,
      openExternal: openExternalImpl,
      reload() {
        return rpc('runtime.reload', {});
      },
    },
    clipboard: {
      readText() {
        return rpc('clipboard.readText', {});
      },
      writeText(text) {
        return rpc('clipboard.writeText', { text: String(text ?? '') }).then(() => undefined);
      },
    },
    permissions: {
      contains(query) {
        return rpc('permissions.contains', { query });
      },
    },
    net: {
      async fetch(input, init = {}) {
        const signal = pickSignal(init?.signal !== undefined ? init.signal : typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined);
        if (signal?.aborted) throw createStandardAbortError(signal);
        const normalized = await normalizeNetFetchArgs(input, init);
        const fetchRequestId = nextId('fetch');
        const res = await rpcAbortable('net.fetch', { ...normalized, fetchRequestId }, signal, 'net.fetchAbort', { fetchRequestId });
        const status = typeof res?.status === 'number' ? res.status : 200;
        const nullBody = status === 101 || status === 204 || status === 205 || status === 304;
        const bodyBase64 = typeof res?.body_base64 === 'string' ? res.body_base64 : typeof res?.bodyBase64 === 'string' ? res.bodyBase64 : undefined;
        const bodyText = typeof res?.body_text === 'string' ? res.body_text : typeof res?.bodyText === 'string' ? res.bodyText : typeof res?.body === 'string' ? res.body : '';
        const statusText = typeof res?.status_text === 'string' ? res.status_text : typeof res?.statusText === 'string' ? res.statusText : '';
        const response = new Response(nullBody ? null : bodyBase64 !== undefined ? base64ToBytes(bodyBase64) : bodyText, { status, statusText, headers: res?.headers ?? {} });
        if (typeof res?.redirected === 'boolean') try { Object.defineProperty(response, 'redirected', { value: res.redirected, configurable: true }); } catch {}
        return response;
      },
    },
    backend: Object.freeze({
      async call(method, args, options) {
        if (typeof method !== 'string' || !method.trim()) throw new TypeError('ctx.backend.call requires a non-empty method string');
        const hasArgs = arguments.length >= 2 && args !== undefined;
        const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : undefined;
        const signal = pickSignal(opts?.signal);
        const timeoutMs = opts && typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? Math.floor(opts.timeoutMs) : 120_000;
        const callRequestId = nextId('bcall');
        const res = await rpcAbortable('backend.call', { method: method.trim(), ...(hasArgs ? { args, hasArgs: true } : {}), timeoutMs, callRequestId }, signal, 'backend.callAbort', { callRequestId }, { timeoutMs });
        return res && typeof res === 'object' && Object.hasOwn(res, 'result') ? res.result : res;
      },
    }),
    mcp: {
      callTool(serverName, toolName, args = {}) {
        return rpc('mcp.callTool', { serverName, toolName, args });
      },
    },
    ui: {
      async pickFile(opts = {}) {
        const res = await rpc('ui.pickFile', {
          ...(opts?.accept !== undefined ? { accept: opts.accept } : {}),
        });
        if (!res || typeof res !== 'object') return null;
        const bytes = typeof res.bytesBase64 === 'string' ? base64ToBytes(res.bytesBase64) : new Uint8Array(0);
        return {
          name: String(res.name ?? ''),
          size: typeof res.size === 'number' ? res.size : bytes.byteLength,
          type: String(res.type ?? ''),
          text: typeof res.text === 'string' ? res.text : new TextDecoder().decode(bytes),
          bytes,
        };
      },
      async saveFile(opts) {
        if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('ctx.ui.saveFile requires an options object');
        const fileName = typeof opts.fileName === 'string' ? opts.fileName.trim() : '';
        if (!fileName) throw new TypeError('ctx.ui.saveFile requires a non-empty fileName');
        if (opts.data == null) throw new TypeError('ctx.ui.saveFile requires data');
        const userActivated = readUserActivationFlag(), encoded = await encodeSaveDataInput(opts.data, opts.mimeType);
        const res = await rpc('ui.saveFile', { fileName, ...encoded, ...(userActivated !== undefined ? { userActivated } : {}) });
        return res && typeof res === 'object' && res.saved === true ? { saved: true, fileName: typeof res.fileName === 'string' && res.fileName ? res.fileName : fileName } : { saved: false };
      },
      registerPage(def) {
        const pageId = String(def?.id ?? '');
        if (viewMode === 'sessionCard' || (viewMode === 'page' && pageId !== targetPageId)) return createNoopDisposable();
        const prevDef = pages.get(def.id), hasMount = typeof (def.mount ?? def.render) === 'function';
        const preserveMount = viewMode === 'page' || shouldPreserveExistingMount('page', def.id, prevDef, def);
        const normalizedTitle = normalizeTitleSpecInput(def.title);
        pages.set(def.id, def);
        void rpc('ui.registerPage', { id: def.id, ...(normalizedTitle !== undefined ? { title: normalizedTitle } : {}), icon: def.icon, url: def.url, html: def.html, hasMount, ...(preserveMount ? { preserveMount: true } : {}) }).catch(() => {});
        if (viewMode === 'page' && pageId === targetPageId && (hasMount || typeof def.html === 'string') && !viewSlots.get('page:' + pageId)?.mounted) pendingCardMountPromises.push(mountRegisteredView('page', pageId));
        return attachSetTitle(toHybridDisposable(() => {
          if (pages.get(def.id) !== def) return;
          pages.delete(def.id);
          unmountRegisteredView('page', def.id);
          if (
            !marketplacePages.has(def.id) &&
            (viewSlots.has('marketplacePage:' + def.id) || activeMountCleanups.has('marketplacePage:' + def.id))
          ) {
            unmountRegisteredView('marketplacePage', def.id);
          }
          if (viewMode === 'primary') void rpc('ui.unregisterPage', { id: def.id }).catch(() => {});
        }), 'page', def.id, pages);
      },
      openPage(id) {
        return rpc('ui.openPage', { id }).then(() => undefined);
      },
      closePage(id) {
        return rpc('ui.closePage', { id }).then(() => undefined);
      },
      registerMarketplacePage(idOrDef, maybeDef) {
        if (viewMode !== 'primary') {
          return createNoopDisposable();
        }
        const isObjFirst = idOrDef !== null && typeof idOrDef === 'object' && !Array.isArray(idOrDef);
        const marketplaceId = isObjFirst
          ? String(idOrDef.id ?? idOrDef.marketplaceId ?? '').trim()
          : String(idOrDef ?? '').trim();
        const rawDef = isObjFirst
          ? idOrDef
          : typeof maybeDef === 'function'
            ? { mount: maybeDef }
            : maybeDef && typeof maybeDef === 'object' && !Array.isArray(maybeDef)
              ? maybeDef
              : null;
        if (!marketplaceId) {
          throw new TypeError('ctx.ui.registerMarketplacePage requires a non-empty marketplaceId');
        }
        if (!rawDef) {
          throw new TypeError('ctx.ui.registerMarketplacePage requires a page definition');
        }
        const normalizedTitle = normalizeTitleSpecInput(rawDef.title);
        const payload = {
          marketplaceId,
          ...(typeof normalizedTitle === 'string' ? (normalizedTitle.trim() ? { title: normalizedTitle.trim() } : {}) : titleProp(normalizedTitle)),
          ...(typeof rawDef.url === 'string' ? { url: rawDef.url } : {}),
          ...(typeof rawDef.html === 'string' ? { html: rawDef.html } : {}),
          hasMount: typeof (rawDef.mount ?? rawDef.render) === 'function',
        };
        if (Array.isArray(effectiveScopes) && !effectiveScopes.includes('plugins:manage')) {
          void rpc('ui.registerMarketplacePage', payload).catch(() => {});
          throw Object.assign(new Error('Plugin "' + currentEnv.pluginId + '" lacks permission scope "plugins:manage"'), { code: 'PERMISSION_DENIED' });
        }
        if (Array.isArray(declaredMarketplaceIds) && !declaredMarketplaceIds.includes(marketplaceId)) {
          void rpc('ui.registerMarketplacePage', payload).catch(() => {});
          throw Object.assign(new Error('Plugin "' + currentEnv.pluginId + '" does not declare marketplace "' + marketplaceId + '"'), { code: 'INVALID_MARKETPLACE_ID' });
        }
        const def = { ...rawDef, id: marketplaceId };
        marketplacePages.set(marketplaceId, def);
        void rpc('ui.registerMarketplacePage', payload).catch(() => { if (marketplacePages.get(marketplaceId) === def) marketplacePages.delete(marketplaceId); });
        return attachSetTitle(toHybridDisposable(() => {
          if (marketplacePages.get(marketplaceId) === def) {
            marketplacePages.delete(marketplaceId);
            unmountRegisteredView('marketplacePage', marketplaceId);
            void rpc('ui.unregisterMarketplacePage', { marketplaceId }).catch(() => {});
          }
        }), 'marketplacePage', marketplaceId, null);
      },
      registerPanel(def) {
        if (viewMode !== 'primary') return createNoopDisposable();
        const preserveMount = shouldPreserveExistingMount('panel', def.id, panels.get(def.id), def);
        const normalizedTitle = normalizeTitleSpecInput(def.title);
        panels.set(def.id, def);
        void rpc('ui.registerPanel', { id: def.id, ...(normalizedTitle !== undefined ? { title: normalizedTitle } : {}), icon: def.icon, expandable: def.expandable, keepAlive: def.keepAlive, url: def.url, html: def.html, hasMount: typeof (def.mount ?? def.render) === 'function', ...(preserveMount ? { preserveMount: true } : {}) }).catch(() => {});
        return attachSetTitle(toHybridDisposable(() => {
          if (panels.get(def.id) === def) panels.delete(def.id);
          unmountRegisteredView('panel', def.id);
          void rpc('ui.unregisterPanel', { id: def.id }).catch(() => {});
        }), 'panel', def.id, panels);
      },
      openPanel(id, params) {
        return rpc('ui.openPanel', { id, ...(arguments.length >= 2 && params !== undefined ? { hasParams: true, params } : {}) }).then(() => undefined);
      },
      closePanel(id) {
        return rpc('ui.closePanel', { ...(typeof id === 'string' && id ? { id } : {}) }).then(() => undefined);
      },
      registerSessionCard(def) {
        const cardId = String(def?.id ?? '');
        if (viewMode === 'page' || (viewMode === 'sessionCard' && cardId !== targetCardId)) {
          return { setSummary() {}, setTitle: () => Promise.resolve(), update() {}, dispose() {} };
        }
        const hasMount = typeof (def.mount ?? def.render) === 'function', cardPrefix = cardId + ':';
        sessionCards.set(cardId, def);
        void rpc('ui.registerSessionCard', {
          id: cardId,
          ...titleProp(normalizeTitleSpecInput(def.title)),
          ...(typeof def.order === 'number' ? { order: def.order } : {}),
          ...(typeof def.collapsed === 'boolean' ? { collapsed: def.collapsed } : {}),
          ...(typeof def.url === 'string' ? { url: def.url } : {}),
          ...(typeof def.html === 'string' ? { html: def.html } : {}),
          hasMount,
        }).catch(() => {});
        const cardHandle = attachSetTitle({
          setSummary(text, tone) {
            void rpc('ui.setSessionCardSummary', {
              id: cardId,
              text: text === undefined || text === null ? '' : String(text),
              ...(typeof tone === 'string' ? { tone } : {}),
            }).catch(() => {});
          },
          update(data) {
            for (const key of Array.from(sessionCardActions.keys())) {
              if (key.startsWith(cardPrefix)) sessionCardActions.delete(key);
            }
            for (const key of Array.from(sessionCardToggles.keys())) {
              if (key.startsWith(cardPrefix)) sessionCardToggles.delete(key);
            }
            let serialized = null;
            if (data !== null && data !== undefined && typeof data === 'object') {
              const actions = Array.isArray(data.actions)
                ? data.actions.map((action, index) => {
                    const actionId =
                      typeof action.id === 'string' && action.id.length > 0
                        ? action.id
                        : 'action_' + index;
                    const targetKey = cardPrefix + actionId;
                    if (typeof action.onClick === 'function') {
                      sessionCardActions.set(targetKey, action.onClick);
                    }
                    return { id: actionId, label: action.label, targetId: targetKey };
                  })
                : undefined;
              const toggles = Array.isArray(data.toggles)
                ? data.toggles.map((toggle, index) => {
                    const toggleId =
                      typeof toggle.id === 'string' && toggle.id.length > 0
                        ? toggle.id
                        : 'toggle_' + index;
                    const targetKey = cardPrefix + toggleId;
                    if (typeof toggle.onChange === 'function') {
                      sessionCardToggles.set(targetKey, toggle.onChange);
                    }
                    return {
                      id: toggleId,
                      label: toggle.label,
                      checked: Boolean(toggle.checked),
                      targetId: targetKey,
                    };
                  })
                : undefined;
              const defaultExpanded =
                typeof data.defaultExpanded === 'boolean'
                  ? data.defaultExpanded
                  : typeof data.collapsed === 'boolean'
                    ? !data.collapsed
                    : typeof def.collapsed === 'boolean'
                      ? !def.collapsed
                      : undefined;
              serialized = {
                badge: data.badge,
                tone: data.tone,
                defaultExpanded,
                progress: data.progress,
                rows: data.rows,
                summary: data.summary,
                toggles,
                actions,
              };
            }
            if (viewMode === 'sessionCard' && !hasMount && typeof def.url !== 'string') {
              const container =
                rootContainer ??
                (typeof document !== 'undefined'
                  ? document.getElementById('kimi-plugin-root')
                  : null);
              renderLegacySessionCardDom(container, data);
            }
            void rpc('ui.updateSessionCard', { id: cardId, data: serialized }).catch(() => {});
          },
          dispose() {
            sessionCards.delete(cardId);
            sessionCardHandles.delete(cardId);
            if (viewMode === 'sessionCard') {
              unmountRegisteredView('sessionCard', cardId);
              return;
            }
            for (const key of Array.from(sessionCardActions.keys())) {
              if (key.startsWith(cardPrefix)) sessionCardActions.delete(key);
            }
            for (const key of Array.from(sessionCardToggles.keys())) {
              if (key.startsWith(cardPrefix)) sessionCardToggles.delete(key);
            }
            void rpc('ui.unregisterSessionCard', { id: cardId }).catch(() => {});
          },
        }, 'sessionCard', cardId, sessionCards);

        sessionCardHandles.set(cardId, cardHandle);

        if (viewMode === 'sessionCard' && cardId === targetCardId && (hasMount || typeof def.html === 'string')) {
          pendingCardMountPromises.push(mountRegisteredView('sessionCard', cardId));
        }

        return cardHandle;
      },
    },
    session: {
      getCurrent() {
        return rpc('session.getCurrent', {});
      },
      getMessages(opts = {}) {
        return rpc('session.getMessages', opts);
      },
      get(sessionId) {
        return rpc('session.get', { sessionId });
      },
      listTurns(opts = {}) {
        return rpc('session.listTurns', opts);
      },
      onEvent(sessionIdOrCb, maybeCbOrOpts) {
        const hasFirstSessionId = typeof sessionIdOrCb === 'string';
        const cb = hasFirstSessionId ? maybeCbOrOpts : sessionIdOrCb;
        if (typeof cb !== 'function') {
          throw new TypeError('ctx.session.onEvent requires a callback function');
        }
        const filterSessionId = hasFirstSessionId
          ? sessionIdOrCb.trim()
          : typeof maybeCbOrOpts?.sessionId === 'string'
            ? maybeCbOrOpts.sessionId.trim()
            : '';
        const entry = { cb, filterSessionId };
        sessionEventSubs.add(entry);
        if (filterSessionId) {
          void retainSessionWatch(filterSessionId, false).catch(() => {});
        } else {
          globalSessionSubCount += 1;
          if (!sessionEventsSubscribed) {
            sessionEventsSubscribed = true;
            void rpc('session.subscribeEvents', {}).catch(() => {});
          }
        }
        return toHybridDisposable(() => {
          if (!sessionEventSubs.delete(entry)) return;
          if (filterSessionId) {
            releaseSessionWatch(filterSessionId);
          } else {
            globalSessionSubCount = Math.max(0, globalSessionSubCount - 1);
            if (sessionEventsSubscribed && globalSessionSubCount === 0) {
              sessionEventsSubscribed = false;
              void rpc('session.unsubscribeEvents', {}).catch(() => {});
            }
          }
        });
      },
      sendPrompt(inputOrSessionId, maybeText) {
        if (typeof inputOrSessionId === 'string' && typeof maybeText === 'string') {
          return rpc('session.sendPrompt', {
            sessionId: inputOrSessionId,
            text: maybeText,
            background: true,
          });
        }
        const payload = typeof inputOrSessionId === 'string' ? { text: inputOrSessionId } : inputOrSessionId;
        return rpc('session.sendPrompt', payload);
      },
      runPrompt(input) {
        return runPromptImpl(input);
      },
      ask(input) {
        return runPromptImpl(input);
      },
      fillDraft(input) {
        const payload = typeof input === 'string' ? { text: input } : input;
        return rpc('session.fillDraft', payload).then(() => undefined);
      },
      steer(inputOrSessionId, maybeText) {
        if (typeof inputOrSessionId === 'string' && typeof maybeText === 'string') {
          return rpc('session.steer', { sessionId: inputOrSessionId, text: maybeText }).then(() => undefined);
        }
        const payload = typeof inputOrSessionId === 'string' ? { text: inputOrSessionId } : inputOrSessionId;
        return rpc('session.steer', payload).then(() => undefined);
      },
      cancel(opts = {}) {
        const payload = typeof opts === 'string' ? { sessionId: opts } : opts;
        return rpc('session.cancel', payload).then(() => undefined);
      },
      rename(sessionIdOrOpts, maybeTitle) {
        const payload =
          typeof sessionIdOrOpts === 'string'
            ? { sessionId: sessionIdOrOpts, title: typeof maybeTitle === 'string' ? maybeTitle : '' }
            : { ...(sessionIdOrOpts || {}) };
        return rpc('session.rename', payload);
      },
      generateTitle(sessionIdOrOpts, maybeOpts) {
        const payload =
          typeof sessionIdOrOpts === 'string'
            ? { ...(maybeOpts || {}), sessionId: sessionIdOrOpts }
            : { ...(sessionIdOrOpts || {}) };
        return rpc('session.generateTitle', payload);
      },
      compact(sessionIdOrOpts, maybeOpts) {
        const payload =
          typeof sessionIdOrOpts === 'string'
            ? typeof maybeOpts === 'string'
              ? { sessionId: sessionIdOrOpts, instruction: maybeOpts }
              : { ...(maybeOpts || {}), sessionId: sessionIdOrOpts }
            : { ...(sessionIdOrOpts || {}) };
        return rpc('session.compact', payload);
      },
      undo(sessionIdOrOpts, maybeTurnId) {
        const payload =
          typeof sessionIdOrOpts === 'string'
            ? typeof maybeTurnId === 'string'
              ? { sessionId: sessionIdOrOpts, turnId: maybeTurnId }
              : { ...(maybeTurnId || {}), sessionId: sessionIdOrOpts }
            : { ...(sessionIdOrOpts || {}) };
        return rpc('session.undo', payload);
      },
      fork(sessionIdOrOpts, maybeOpts) {
        const payload =
          typeof sessionIdOrOpts === 'string'
            ? { ...(maybeOpts || {}), sessionId: sessionIdOrOpts }
            : { ...(sessionIdOrOpts || {}) };
        return rpc('session.fork', payload);
      },
      listInteractions(sessionIdOrOpts) {
        const payload =
          typeof sessionIdOrOpts === 'string'
            ? { sessionId: sessionIdOrOpts }
            : { ...(sessionIdOrOpts || {}) };
        return rpc('session.listInteractions', payload);
      },
      respondApproval(input) {
        if (!input || typeof input !== 'object') {
          throw new TypeError('ctx.session.respondApproval requires an options object');
        }
        return rpc('session.respondApproval', { ...input });
      },
      respondQuestion(input) {
        if (!input || typeof input !== 'object') {
          throw new TypeError('ctx.session.respondQuestion requires an options object');
        }
        return rpc('session.respondQuestion', { ...input });
      },
    },
    workspace: {
      getCurrent() {
        return rpc('workspace.getCurrent', {});
      },
      getGitStatus(opts = {}) { const [p, rOpts] = splitRpcTimeout(opts); return rpc('workspace.getGitStatus', p, rOpts); },
      listFiles(opts = {}) { const [p, rOpts] = splitRpcTimeout(opts); return rpc('workspace.listFiles', p, rOpts); },
      readText(relativePath, opts = {}) {
        const [extra, rOpts] = splitRpcTimeout(opts);
        return rpc('workspace.readText', { path: typeof relativePath === 'string' ? relativePath : String(relativePath ?? ''), ...(typeof extra.maxBytes === 'number' && Number.isFinite(extra.maxBytes) ? { maxBytes: extra.maxBytes } : {}) }, rOpts);
      },
      listWorkspaces() {
        return rpc('workspace.listWorkspaces', {});
      },
      listSessions(opts = {}) {
        return rpc('workspace.listSessions', opts);
      },
      createSession(input = {}) {
        const [p, rOpts] = splitRpcTimeout(input);
        return rpc('workspace.createSession', p, rOpts);
      },
      openSession(input) {
        const sessionId = typeof input === 'string' ? input : input?.sessionId;
        return rpc('workspace.activateSession', { sessionId }).then(() => undefined);
      },
      activateSession(input) {
        const sessionId = typeof input === 'string' ? input : input?.sessionId;
        return rpc('workspace.activateSession', { sessionId }).then(() => undefined);
      },
      removeMergedWorktree(input, maybeOpts) {
        const sessionId = typeof input === 'string' ? input : input?.sessionId;
        const [, rOpts] = splitRpcTimeout(typeof input === 'object' && input ? input : maybeOpts);
        return rpc('workspace.removeWorktree', { sessionId }, rOpts);
      },
      removeWorktree(input, maybeOpts) {
        const sessionId = typeof input === 'string' ? input : input?.sessionId;
        const [, rOpts] = splitRpcTimeout(typeof input === 'object' && input ? input : maybeOpts);
        return rpc('workspace.removeWorktree', { sessionId }, rOpts);
      },
      forkSession(sessionIdOrOpts, maybeOpts) {
        const raw = typeof sessionIdOrOpts === 'string' ? { ...(maybeOpts || {}), sessionId: sessionIdOrOpts } : { ...(sessionIdOrOpts || {}) };
        const [payload, rOpts] = splitRpcTimeout(raw);
        return rpc('workspace.forkSession', payload, rOpts);
      },
      archiveSession(input) {
        const sessionId = typeof input === 'string' ? input : input?.sessionId;
        return rpc('workspace.archiveSession', { sessionId });
      },
      restoreSession(input) {
        const sessionId = typeof input === 'string' ? input : input?.sessionId;
        return rpc('workspace.restoreSession', { sessionId });
      },
      deleteSession(input, maybeOpts) {
        const raw = typeof input === 'string' ? { ...(maybeOpts || {}), sessionId: input } : { ...(input || {}) };
        const [payload, rOpts] = splitRpcTimeout(raw);
        return rpc('workspace.deleteSession', payload, rOpts);
      },
    },
    tools: {
      register(def) {
        if (viewMode !== 'primary') return createNoopDisposable();
        const staticTitle = typeof def.title === 'string' && def.title.trim() ? def.title.trim() : undefined;
        const titleTemplate = typeof def.titleTemplate === 'string' && def.titleTemplate.trim() ? def.titleTemplate.trim() : undefined;
        tools.set(def.name, def);
        void rpc('tools.register', {
          name: def.name,
          overwrite: def.overwrite === true,
          ...(def.disclosure !== undefined ? { disclosure: def.disclosure } : {}),
          description: def.description,
          parameters: def.parameters ?? { type: 'object', properties: {} },
          hasPresent: typeof def.present === 'function',
          hasTitle: typeof def.title === 'function',
          ...(staticTitle !== undefined ? { title: staticTitle } : {}),
          ...(titleTemplate !== undefined ? { titleTemplate } : {}),
        }).catch(() => {});
        return {
          dispose() {
            if (tools.get(def.name) === def) {
              tools.delete(def.name);
              void rpc('tools.unregister', { name: def.name }).catch(() => {});
            }
          },
        };
      },
    },
    hooks: {
      on(event, matcherOrFn, maybeFn) {
        const fn = typeof matcherOrFn === 'function' ? matcherOrFn : maybeFn;
        if (typeof fn !== 'function') {
          throw new TypeError('ctx.hooks.on requires a callback function');
        }
        if (viewMode !== 'primary') {
          return createNoopDisposable();
        }
        const matcher =
          typeof matcherOrFn === 'string'
            ? matcherOrFn
            : typeof matcherOrFn === 'object' && matcherOrFn !== null && typeof matcherOrFn.matcher === 'string'
              ? matcherOrFn.matcher
              : undefined;
        const hookId = nextId('hook');
        hooks.set(hookId, { event, matcher, fn });
        void rpc('hooks.register', { hookId, event, matcher }).catch(() => {});
        return toHybridDisposable(() => {
          if (hooks.delete(hookId)) {
            void rpc('hooks.unregister', { hookId }).catch(() => {});
          }
        });
      },
    },
    commands: {
      register(def) {
        if (viewMode !== 'primary') {
          return createNoopDisposable();
        }
        commands.set(def.name, def);
        void rpc('commands.register', {
          name: def.name,
          description: def.description,
        }).catch(() => {});
        return {
          dispose() {
            if (commands.get(def.name) === def) {
              commands.delete(def.name);
              void rpc('commands.unregister', { name: def.name }).catch(() => {});
            }
          },
        };
      },
    },
    providers: Object.freeze({
      async register(input) {
        if (!input || typeof input !== 'object' || Array.isArray(input)) {
          throw new TypeError('ctx.providers.register requires a provider configuration object');
        }
        const rawId = typeof input.id === 'string' ? input.id.trim() : '';
        if (!rawId) {
          throw new TypeError('ctx.providers.register requires a non-empty provider id');
        }
        const res = await rpc('providers.register', { provider: input });
        const providerId =
          res && typeof res === 'object' && typeof res.providerId === 'string' && res.providerId
            ? res.providerId
            : rawId;
        return {
          async dispose() {
            if (bridgeDisposing) {
              return;
            }
            await rpc('providers.unregister', { providerId });
          },
        };
      },
      async unregister(providerId) {
        const cleanId = typeof providerId === 'string' ? providerId.trim() : '';
        if (!cleanId) {
          throw new TypeError('ctx.providers.unregister requires a non-empty providerId');
        }
        if (bridgeDisposing) {
          return undefined;
        }
        await rpc('providers.unregister', { providerId: cleanId });
        return undefined;
      },
    }),
    composer: {
      registerMention: registerMentionImpl,
      registerMentionSource: registerMentionImpl,
      async insertReference(input) {
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('ctx.composer.insertReference requires an options object');
        const rawItems = [...(input.image != null ? [input.image] : []), ...(Array.isArray(input.attachments) ? input.attachments : [])];
        const attachments = [];
        let totalBytes = 0;
        for (const item of rawItems) {
          const norm = await normalizeComposerAttachmentItem(item);
          totalBytes += Math.floor((norm.dataBase64.length * 3) / 4);
          if (totalBytes > COMPOSER_ATTACHMENT_MAX_BYTES) throw new Error('Composer image attachments exceed 10 MB total limit');
          attachments.push(norm);
        }
        const payload = {};
        for (const [k, v] of Object.entries(input)) if (k !== 'image' && k !== 'attachments') payload[k] = v;
        if (attachments.length > 0) payload.attachments = attachments;
        await rpc('composer.insertReference', payload);
      },
    },
    plugins: Object.freeze({
      list() {
        return rpc('plugins.list', {});
      },
      onChange(cb) {
        if (typeof cb !== 'function') {
          throw new TypeError('ctx.plugins.onChange requires a callback function');
        }
        if (Array.isArray(effectiveScopes) && !effectiveScopes.includes('plugins:manage')) {
          void rpc('plugins.subscribeChanges', {}).catch(() => {});
          const err = new Error('Plugin "' + currentEnv.pluginId + '" lacks permission scope "plugins:manage"');
          err.code = 'PERMISSION_DENIED';
          throw err;
        }
        const listener = () => {
          cb();
        };
        const sub = addChannelListener('plugins.change', listener);
        if (!pluginsChangesSubscribed) {
          pluginsChangesSubscribed = true;
          void rpc('plugins.subscribeChanges', {}).catch(() => {
            pluginsChangesSubscribed = false;
            sub();
          });
        }
        return toHybridDisposable(() => {
          sub();
          const set = eventListeners.get('plugins.change');
          if (pluginsChangesSubscribed && (!set || set.size === 0)) {
            pluginsChangesSubscribed = false;
            void rpc('plugins.unsubscribeChanges', {}).catch(() => {});
          }
        });
      },
      install(opts) {
        const source =
          opts && typeof opts === 'object' && typeof opts.source === 'string' ? opts.source : '';
        return rpc('plugins.install', { source });
      },
      reload(pluginId) {
        return rpc('plugins.reload', {
          pluginId: typeof pluginId === 'string' ? pluginId : '',
        }).then(() => undefined);
      },
      openDetails(pluginId) {
        return rpc('plugins.openDetails', {
          pluginId: typeof pluginId === 'string' ? pluginId : '',
        }).then(() => undefined);
      },
      exportPackage(pluginIdOrOpts, maybeOpts) {
        const isObj = pluginIdOrOpts !== null && typeof pluginIdOrOpts === 'object' && !Array.isArray(pluginIdOrOpts);
        const pluginId = typeof pluginIdOrOpts === 'string' ? pluginIdOrOpts : isObj && typeof pluginIdOrOpts.pluginId === 'string' ? pluginIdOrOpts.pluginId : '';
        const save = (isObj && pluginIdOrOpts.save === true) || Boolean(maybeOpts && typeof maybeOpts === 'object' && maybeOpts.save === true);
        const userActivated = save ? readUserActivationFlag() : undefined;
        return rpc('plugins.exportPackage', { pluginId, ...(save ? { save: true } : {}), ...(userActivated !== undefined ? { userActivated } : {}) });
      },
    }),
  };

  Object.defineProperty(ctx, '__awaitPendingCardMounts', {
    enumerable: false,
    configurable: false,
    value: async () => {
      if (pendingCardMountPromises.length > 0) {
        await Promise.all(pendingCardMountPromises.splice(0, pendingCardMountPromises.length));
      }
    },
  });

  Object.defineProperty(ctx, '__disposeBridge', { enumerable: false, configurable: false, value: () => disposeAllSubscriptions(true) });

  Object.defineProperty(ctx, '__reportSessionCardHeight', {
    enumerable: false,
    configurable: false,
    value: (id, height, contentHeight) =>
      rpc('ui.reportSessionCardHeight', { id, height, contentHeight }).catch(() => {}),
  });

  return Object.freeze(ctx);
}

function attachSessionCardAutoHeightObserver(root, cardId, reportHeight) {
  if (!root || typeof document === 'undefined') return;
  let lastClamped = -1;
  let lastRaw = -1;

  const measureAndSync = () => {
    const rawHeight = Math.max(
      0,
      Math.ceil(root.scrollHeight || root.getBoundingClientRect?.().height || 0),
    );
    const clamped = Math.min(rawHeight, SESSION_CARD_MAX_HEIGHT);
    const overflowY = rawHeight > SESSION_CARD_MAX_HEIGHT ? 'auto' : 'hidden';
    if (document.documentElement) {
      document.documentElement.style.overflowY = overflowY;
    }
    if (document.body) {
      document.body.style.overflowY = overflowY;
    }
    if (clamped !== lastClamped || rawHeight !== lastRaw) {
      lastClamped = clamped;
      lastRaw = rawHeight;
      reportHeight(cardId, clamped, rawHeight);
    }
  };

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      measureAndSync();
    });
    ro.observe(root);
  }
  if (typeof MutationObserver !== 'undefined') {
    const mo = new MutationObserver(() => {
      measureAndSync();
    });
    mo.observe(root, { childList: true, subtree: true, characterData: true, attributes: true });
  }
  measureAndSync();
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => measureAndSync());
  }
}

const RELATIVE_IMPORT_SPECIFIER_RE =
  /(?<![.$\\w])(?:from\\s*|import\\s*\\(\\s*|import(?:\\s+|(?=['"])))(['"])(\\.\\.?\\/[^'"\\r\\n]+)\\1/g;
const retainedModuleBlobUrls = [];
const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'delete',
  'void',
  'typeof',
  'yield',
  'await',
  'in',
  'of',
  'instanceof',
  'else',
  'do',
]);

function isJsIdentStartCode(code) {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36 ||
    code > 127
  );
}

function isJsIdentPartCode(code) {
  return isJsIdentStartCode(code) || (code >= 48 && code <= 57);
}

function skipJsTrivia(source, start) {
  const len = source.length;
  let idx = start;
  while (idx < len) {
    const c = source[idx];
    if (c === ' ' || c === '\\t' || c === '\\n' || c === '\\r' || c === '\\f' || c === '\\v') {
      idx += 1;
      continue;
    }
    if (c === '/' && source[idx + 1] === '/') {
      idx += 2;
      while (idx < len && source[idx] !== '\\n' && source[idx] !== '\\r') idx += 1;
      continue;
    }
    if (c === '/' && source[idx + 1] === '*') {
      const end = source.indexOf('*/', idx + 2);
      idx = end >= 0 ? end + 2 : len;
      continue;
    }
    break;
  }
  return idx;
}

function matchImportMetaUrlEnd(source, afterImportIdx) {
  let idx = skipJsTrivia(source, afterImportIdx);
  if (source[idx] !== '.') return -1;
  idx = skipJsTrivia(source, idx + 1);
  if (source.slice(idx, idx + 4) !== 'meta' || isJsIdentPartCode(source.charCodeAt(idx + 4))) {
    return -1;
  }
  idx = skipJsTrivia(source, idx + 4);
  if (source[idx] !== '.') return -1;
  idx = skipJsTrivia(source, idx + 1);
  if (source.slice(idx, idx + 3) !== 'url' || isJsIdentPartCode(source.charCodeAt(idx + 3))) {
    return -1;
  }
  const tail = skipJsTrivia(source, idx + 3);
  if (source[tail] === '=' && source[tail + 1] !== '=') {
    return -1;
  }
  return idx + 3;
}

function rewriteImportMetaUrl(sourceText, moduleUrl) {
  if (
    !moduleUrl ||
    typeof sourceText !== 'string' ||
    !sourceText.includes('import') ||
    !sourceText.includes('meta')
  ) {
    return sourceText;
  }
  const replacement = '(' + JSON.stringify(moduleUrl) + ')';
  const len = sourceText.length;
  let out = '';
  let lastCopy = 0;
  let i = 0;
  let braceDepth = 0;
  const templateStack = [];
  let prevToken = '';
  let prevSigChar = '';

  function canStartRegex() {
    return (
      prevSigChar === '' ||
      '(=:[!,;&|?+-*~^%<>{}'.includes(prevSigChar) ||
      (prevToken !== '' && REGEX_PREFIX_KEYWORDS.has(prevToken))
    );
  }

  function scanTemplateChunk() {
    while (i < len) {
      const code = sourceText.charCodeAt(i);
      if (code === 92) {
        i += 2;
        continue;
      }
      if (code === 96) {
        i += 1;
        prevSigChar = String.fromCharCode(96);
        prevToken = '';
        return;
      }
      if (code === 36 && sourceText.charCodeAt(i + 1) === 123) {
        templateStack.push(braceDepth);
        i += 2;
        prevSigChar = '{';
        prevToken = '';
        return;
      }
      i += 1;
    }
  }

  while (i < len) {
    const ch = sourceText[i];
    if (ch === ' ' || ch === '\\t' || ch === '\\n' || ch === '\\r' || ch === '\\f' || ch === '\\v') {
      i += 1;
      continue;
    }
    if (ch === '/' && sourceText[i + 1] === '/') {
      i += 2;
      while (i < len && sourceText[i] !== '\\n' && sourceText[i] !== '\\r') i += 1;
      continue;
    }
    if (ch === '/' && sourceText[i + 1] === '*') {
      const end = sourceText.indexOf('*/', i + 2);
      i = end >= 0 ? end + 2 : len;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      while (i < len && sourceText[i] !== quote) {
        if (sourceText[i] === '\\\\') i += 2;
        else i += 1;
      }
      if (i < len) i += 1;
      prevSigChar = quote;
      prevToken = '';
      continue;
    }
    if (sourceText.charCodeAt(i) === 96) {
      i += 1;
      scanTemplateChunk();
      continue;
    }
    if (ch === '}') {
      if (templateStack.length > 0 && templateStack[templateStack.length - 1] === braceDepth) {
        templateStack.pop();
        i += 1;
        scanTemplateChunk();
        continue;
      }
      if (braceDepth > 0) braceDepth -= 1;
      prevSigChar = '}';
      prevToken = '';
      i += 1;
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
      prevSigChar = '{';
      prevToken = '';
      i += 1;
      continue;
    }
    if (ch === '/' && canStartRegex()) {
      i += 1;
      let inClass = false;
      while (i < len) {
        const rc = sourceText[i];
        if (rc === '\\\\') {
          i += 2;
          continue;
        }
        if (rc === '\\n' || rc === '\\r') break;
        if (rc === '[') {
          inClass = true;
          i += 1;
          continue;
        }
        if (rc === ']') {
          inClass = false;
          i += 1;
          continue;
        }
        if (rc === '/' && !inClass) {
          i += 1;
          while (i < len && isJsIdentPartCode(sourceText.charCodeAt(i))) i += 1;
          break;
        }
        i += 1;
      }
      prevSigChar = '/';
      prevToken = '';
      continue;
    }
    if (isJsIdentStartCode(sourceText.charCodeAt(i))) {
      const start = i;
      i += 1;
      while (i < len && isJsIdentPartCode(sourceText.charCodeAt(i))) i += 1;
      const word = sourceText.slice(start, i);
      if (word === 'import' && prevSigChar !== '.') {
        const metaUrlEnd = matchImportMetaUrlEnd(sourceText, i);
        if (metaUrlEnd > 0) {
          out += sourceText.slice(lastCopy, start) + replacement;
          lastCopy = metaUrlEnd;
          i = metaUrlEnd;
          prevSigChar = ')';
          prevToken = '';
          continue;
        }
      }
      prevToken = word;
      prevSigChar = word[word.length - 1];
      continue;
    }
    prevSigChar = ch;
    prevToken = '';
    i += 1;
  }
  if (lastCopy === 0) return sourceText;
  return out + sourceText.slice(lastCopy);
}

function resolveModuleAssetUrl(resolvedEntryHref, entryKey, modPath) {
  if (!resolvedEntryHref) return '';
  if (modPath === entryKey) return resolvedEntryHref;
  try {
    const base = new URL(resolvedEntryHref);
    base.search = '';
    base.hash = '';
    const depth = entryKey.split('/').length - 1;
    const rootUrl = new URL(depth > 0 ? '../'.repeat(depth) : './', base);
    const encodedRel = modPath.split('/').map(encodeURIComponent).join('/');
    return new URL(encodedRel, rootUrl).href;
  } catch {
    return '';
  }
}

function normalizePosixRelPath(rawPath) {
  const parts = String(rawPath || '').replace(/\\\\/g, '/').split('/');
  const out = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out.length > 0 ? out.join('/') : null;
}

function resolveRelativeModuleSpec(fromModulePath, rawSpec) {
  const cleanSpec = String(rawSpec || '').split('?', 1)[0].split('#', 1)[0];
  const slashIdx = fromModulePath.lastIndexOf('/');
  const baseParts = slashIdx >= 0 ? fromModulePath.slice(0, slashIdx).split('/') : [];
  for (const seg of cleanSpec.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (baseParts.length === 0) return null;
      baseParts.pop();
      continue;
    }
    baseParts.push(seg);
  }
  return baseParts.length > 0 ? baseParts.join('/') : null;
}

async function importInlineModuleBytes(bytes, mime = 'text/javascript') {
  const canUseBlobUrl =
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function';
  if (!canUseBlobUrl) {
    return import('data:' + mime + ';base64,' + bytesToBase64(bytes));
  }
  const blobUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
  try {
    return await import(blobUrl);
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ERR_UNSUPPORTED_ESM_URL_SCHEME') {
      return await import('data:' + mime + ';base64,' + bytesToBase64(bytes));
    }
    throw error;
  } finally {
    if (typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(blobUrl);
    }
  }
}

function createSubmoduleObjectUrl(sourceText, mime = 'text/javascript') {
  const bytes = new TextEncoder().encode(sourceText);
  const isNodeRuntime =
    typeof process !== 'undefined' &&
    Boolean(process && process.versions && process.versions.node);
  if (
    !isNodeRuntime &&
    typeof Blob !== 'undefined' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    retainedModuleBlobUrls.push(url);
    return url;
  }
  return 'data:' + mime + ';base64,' + bytesToBase64(bytes);
}

function buildLinkedEntrySourceFromModuleMap(payload, resolvedEntryHref = '') {
  if (!payload || typeof payload !== 'object') return null;
  const entryKey = normalizePosixRelPath(payload.entry);
  const rawModules = payload.modules;
  if (!entryKey || !rawModules || typeof rawModules !== 'object') return null;
  const decodedSources = new Map();
  const decoder = new TextDecoder('utf-8');
  for (const [key, b64] of Object.entries(rawModules)) {
    const norm = normalizePosixRelPath(key);
    if (norm && typeof b64 === 'string') {
      decodedSources.set(norm, decoder.decode(base64ToBytes(b64)));
    }
  }
  if (!decodedSources.has(entryKey)) return null;

  const visiting = new Set();
  const linkedUrls = new Map();
  const retainedBefore = retainedModuleBlobUrls.length;

  function linkModule(modPath, isEntry) {
    if (!isEntry && linkedUrls.has(modPath)) return linkedUrls.get(modPath);
    if (visiting.has(modPath)) return null;
    const rawCode = decodedSources.get(modPath);
    if (typeof rawCode !== 'string') return null;
    visiting.add(modPath);
    let cycleDetected = false;
    const rewritten = rawCode.replace(RELATIVE_IMPORT_SPECIFIER_RE, (full, quote, spec) => {
      const targetPath = resolveRelativeModuleSpec(modPath, spec);
      if (!targetPath || !decodedSources.has(targetPath)) return full;
      const childUrl = linkModule(targetPath, false);
      if (!childUrl) {
        cycleDetected = true;
        return full;
      }
      const prefixEnd = full.indexOf(quote);
      return full.slice(0, prefixEnd) + quote + childUrl + quote;
    });
    visiting.delete(modPath);
    if (cycleDetected) return null;
    const modAssetUrl = resolveModuleAssetUrl(resolvedEntryHref, entryKey, modPath);
    const finalCode = modAssetUrl ? rewriteImportMetaUrl(rewritten, modAssetUrl) : rewritten;
    if (isEntry) return finalCode;
    const url = createSubmoduleObjectUrl(finalCode);
    linkedUrls.set(modPath, url);
    return url;
  }

  const linkedEntry = linkModule(entryKey, true);
  if (linkedEntry === null) {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      while (retainedModuleBlobUrls.length > retainedBefore) {
        const unusedUrl = retainedModuleBlobUrls.pop();
        if (unusedUrl) URL.revokeObjectURL(unusedUrl);
      }
    }
    return null;
  }
  return linkedEntry;
}

export async function loadSandboxedPluginModule(options = {}) {
  const doc = options.document ?? (typeof document !== 'undefined' ? document : null);
  const bakedEntrySrc = typeof options.entrySrc === 'string' ? options.entrySrc : '';
  const locationHref =
    typeof options.locationHref === 'string'
      ? options.locationHref
      : typeof window !== 'undefined' && window.location
        ? window.location.href
        : '';
  const bootVersion = typeof options.bootVersion === 'string' ? options.bootVersion : '';

  let resolvedEntryHref = '';
  if (bakedEntrySrc) {
    try {
      const resolvedEntryUrl = new URL(bakedEntrySrc, locationHref || undefined);
      if (bootVersion && !resolvedEntryUrl.searchParams.has('v')) {
        resolvedEntryUrl.searchParams.set('v', bootVersion);
      }
      resolvedEntryHref = resolvedEntryUrl.href;
    } catch {}
  }

  const moduleMapEl = doc ? doc.getElementById('kimi-plugin-modules-json') : null;
  const inlineEntryEl = doc ? doc.getElementById('kimi-plugin-entry-b64') : null;
  const inlineMime =
    (inlineEntryEl && inlineEntryEl.getAttribute('data-mime')) || 'text/javascript';
  const allowSrcFallback = Boolean(
    inlineEntryEl && inlineEntryEl.getAttribute('data-allow-src-fallback') === 'true',
  );

  let triedLinkedEntry = false;
  if (moduleMapEl && typeof moduleMapEl.textContent === 'string' && moduleMapEl.textContent.trim()) {
    let parsedMap = null;
    try {
      parsedMap = JSON.parse(moduleMapEl.textContent);
    } catch {}
    const linkedEntrySource = buildLinkedEntrySourceFromModuleMap(parsedMap, resolvedEntryHref);
    if (typeof linkedEntrySource === 'string') {
      triedLinkedEntry = true;
      try {
        return await importInlineModuleBytes(new TextEncoder().encode(linkedEntrySource), inlineMime);
      } catch (inlineError) {
        if (!allowSrcFallback || !resolvedEntryHref || !(inlineError instanceof TypeError)) {
          throw inlineError;
        }
      }
    }
  }

  const inlineB64 =
    inlineEntryEl && typeof inlineEntryEl.textContent === 'string'
      ? inlineEntryEl.textContent.trim()
      : '';
  if (!triedLinkedEntry && inlineB64.length > 0) {
    let inlineBytes = base64ToBytes(inlineB64);
    if (resolvedEntryHref) {
      const decodedEntry = new TextDecoder('utf-8').decode(inlineBytes);
      const rewrittenEntry = rewriteImportMetaUrl(decodedEntry, resolvedEntryHref);
      if (rewrittenEntry !== decodedEntry) {
        inlineBytes = new TextEncoder().encode(rewrittenEntry);
      }
    }
    try {
      return await importInlineModuleBytes(inlineBytes, inlineMime);
    } catch (inlineError) {
      if (!allowSrcFallback || !resolvedEntryHref || !(inlineError instanceof TypeError)) {
        throw inlineError;
      }
    }
  }

  if (!bakedEntrySrc || !resolvedEntryHref) {
    throw new Error('Plugin host HTML has no server-verified entry module');
  }
  return import(resolvedEntryHref);
}

export function setupHostBootstrap(targetWindow, targetDocument) {
  const win = targetWindow ?? (typeof window !== 'undefined' ? window : null);
  const doc = targetDocument ?? (typeof document !== 'undefined' ? document : null);
  if (!win || !doc) return;
  const root = doc.getElementById('kimi-plugin-root');
  if (!root) return;

  const bakedPluginId = root.getAttribute('data-plugin-id') || '', bakedEntrySrc = root.getAttribute('data-entry-src') || '';
  const params = new URLSearchParams(win.location ? win.location.search : ''), handshakeNonce = params.get('nonce') || '';
  const initialTheme = params.get('theme'), rawMode = params.get('mode');
  const viewMode = rawMode === 'sessionCard' ? 'sessionCard' : rawMode === 'page' ? 'page' : 'primary';
  const targetCardId = params.get('cardId') || '', targetPageId = params.get('pageId') || '';
  if ((viewMode === 'sessionCard' || viewMode === 'page') && doc.documentElement) doc.documentElement.setAttribute('data-kimi-view-mode', viewMode);
  if (initialTheme === 'dark' || initialTheme === 'light') syncDocumentTheme(initialTheme);

  let initialized = false, hostPort = null, activeCtx = null, readyRetryTimer = null, readyRetries = 0;
  const stopReadyRetry = () => { if (readyRetryTimer !== null) { clearInterval(readyRetryTimer); readyRetryTimer = null; } };

  win.addEventListener('pagehide', () => {
    stopReadyRetry();
    if (activeCtx && typeof activeCtx.__disposeBridge === 'function') try { activeCtx.__disposeBridge(); } catch {}
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      while (retainedModuleBlobUrls.length > 0) { const url = retainedModuleBlobUrls.pop(); if (url) URL.revokeObjectURL(url); }
    }
  });

  win.addEventListener('error', (ev) => {
    if (!hostPort) return;
    const msg = ev?.error instanceof Error ? ev.error.message : String(ev?.message ?? 'Uncaught sandbox error');
    try {
      hostPort.postMessage({ type: 'kimi.plugin.runtimeError', message: msg });
    } catch {}
  });

  win.addEventListener('unhandledrejection', (ev) => {
    if (!hostPort) return;
    const reason = ev?.reason;
    const msg = reason instanceof Error ? reason.message : String(reason ?? 'Unhandled promise rejection');
    try {
      hostPort.postMessage({ type: 'kimi.plugin.runtimeError', message: msg });
    } catch {}
  });

  win.addEventListener('message', async (event) => {
    if (initialized) return;
    if (win.parent && event.source !== win.parent) return;
    const data = event.data;
    if (!data || data.type !== 'kimi.plugin.init') return;
    const port = event.ports && event.ports[0];
    if (!port) return;
    initialized = true;
    stopReadyRetry();
    hostPort = port;

    const initEnv = {
      ...data,
      viewMode,
      targetCardId,
      targetPageId,
      pluginId: bakedPluginId || (typeof data.pluginId === 'string' ? data.pluginId : ''),
    };
    const ctx = createKimiBridge(port, initEnv, root);
    activeCtx = ctx;
    if (win === (typeof window !== 'undefined' ? window : null)) {
      if (typeof globalThis.fetch === 'function') {
        const origFetch = globalThis.fetch.bind(globalThis);
        globalThis.fetch = createPluginFetch(ctx, origFetch);
      } else {
        globalThis.fetch = createPluginFetch(ctx, null);
      }
    }
    try {
      const mod = await loadSandboxedPluginModule({
        document: doc,
        entrySrc: bakedEntrySrc,
        locationHref: win.location ? win.location.href : '',
        bootVersion: params.get('v') || '',
      });
      const activate = typeof mod.activate === 'function' ? mod.activate : mod.default;
      if (typeof activate === 'function') {
        await activate(ctx);
      }
      if (typeof ctx.__awaitPendingCardMounts === 'function') {
        await ctx.__awaitPendingCardMounts();
      }
      if (viewMode === 'sessionCard' && targetCardId) {
        attachSessionCardAutoHeightObserver(root, targetCardId, (id, height, raw) => {
          ctx.__reportSessionCardHeight(id, height, raw);
        });
        port.postMessage({
          type: 'kimi.plugin.card.activated',
          pluginId: ctx.pluginId,
          cardId: targetCardId,
        });
      } else if (viewMode === 'page' && targetPageId) {
        port.postMessage({
          type: 'kimi.plugin.page.activated',
          pluginId: ctx.pluginId,
          pageId: targetPageId,
        });
      } else {
        port.postMessage({ type: 'kimi.plugin.activated', pluginId: ctx.pluginId });
      }
    } catch (error) {
      port.postMessage({
        type: 'kimi.plugin.error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  if (win.parent && win.parent !== win) {
    const postReady = (isRetry) => {
      if (initialized || !win.parent || win.parent === win) { stopReadyRetry(); return; }
      const base = { pluginId: bakedPluginId || undefined, nonce: handshakeNonce, ...(isRetry ? { retry: true } : {}) };
      const msg = viewMode === 'sessionCard' && targetCardId ? { type: 'kimi.plugin.card.ready', cardId: targetCardId, ...base }
        : viewMode === 'page' && targetPageId ? { type: 'kimi.plugin.page.ready', pageId: targetPageId, ...base }
        : { type: 'kimi.plugin.ready', ...base };
      win.parent.postMessage(msg, '*');
    };
    postReady(false);
    if (!initialized) {
      readyRetryTimer = setInterval(() => {
        if (initialized || readyRetries >= MAX_READY_RETRIES) stopReadyRetry();
        else { readyRetries += 1; postReady(true); }
      }, READY_RETRY_INTERVAL_MS);
    }
  }
}

setupHostBootstrap();
`;
