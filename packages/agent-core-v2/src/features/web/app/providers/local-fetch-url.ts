import { sliceOnCodePointBoundary } from '@moonshot-ai/core/utils/code-points';
import { Readability } from '@mozilla/readability';
import { parseHTML as rawParseHTML } from 'linkedom';
import type { Dispatcher } from 'undici';

import { isProxyConfigured } from '#/_base/utils/proxy';
import { Error2, ErrorCodes } from '#/errors';

import { HttpFetchError, type UrlFetcher, type UrlFetchResult } from '../tools/fetch-url-types';
import { readHttpErrorBody } from '../http-error-body';
import { createFetchUrlDispatcher } from './fetch-url-dispatcher';

type ReadabilityDocument = ConstructorParameters<typeof Readability>[0];

interface DomElementLike {
  nodeType: number;
  tagName?: string | null;
  data?: string;
  textContent: string | null;
  childNodes?: ArrayLike<DomElementLike>;
  parentNode?: DomElementLike | null;
  getAttribute?(name: string): string | null;
  hasAttribute?(name: string): boolean;
  querySelector(selector: string): DomElementLike | null;
  querySelectorAll(selector: string): ArrayLike<DomElementLike>;
}
interface DomParseResult {
  document: DomElementLike;
}
const parseHTML = rawParseHTML as unknown as (html: string) => DomParseResult;

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36';

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

const MAX_REDIRECT_HOPS = 10;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const SKIP_TAGS = new Set([
  'script',
  'style',
  'noscript',
  'iframe',
  'object',
  'embed',
  'template',
  'head',
  'meta',
  'link',
  'svg',
  'canvas',
]);

const BLOCK_TAGS = new Set([
  'html',
  'body',
  'p',
  'div',
  'section',
  'article',
  'main',
  'aside',
  'header',
  'footer',
  'nav',
  'ul',
  'ol',
  'blockquote',
  'dl',
  'dt',
  'dd',
  'form',
  'fieldset',
  'figure',
  'figcaption',
  'details',
  'summary',
  'pre',
  'table',
  'hr',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'center',
]);

const NON_CONTENT_LINK_SCHEMES = ['javascript:', 'data:', 'mailto:', 'tel:'];

const MAX_RENDER_DEPTH = 200;

export interface LocalFetchURLProviderOptions {
  userAgent?: string;
  fetchImpl?: typeof fetch;
  maxBytes?: number;
}

export class LocalFetchURLProvider implements UrlFetcher {
  private readonly userAgent: string;
  private readonly fetchImpl: typeof fetch;
  private readonly maxBytes: number;
  private readonly dispatcher?: Dispatcher;

  constructor(options: LocalFetchURLProviderOptions = {}) {
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    if (options.fetchImpl === undefined && !isProxyConfigured(process.env)) {
      this.dispatcher = createFetchUrlDispatcher();
    }
  }

  async fetch(
    url: string,
    options?: { toolCallId?: string; signal?: AbortSignal },
  ): Promise<UrlFetchResult> {
    const { response, finalUrl } = await this.requestWithRedirects(url, options?.signal);
    return this.readResponse(response, finalUrl);
  }

  private async readResponse(response: Response, finalUrl: string): Promise<UrlFetchResult> {
    if (response.status >= 400) {
      const { message, rawErrorBody } = await readHttpErrorBody(response);
      const retryAfter = response.headers.get('retry-after');
      const detail = retryAfter === null ? message : `${message}\nRetry-After: ${retryAfter.slice(0, 100)}`;
      throw new HttpFetchError(response.status, detail, { rawErrorBody });
    }

    const contentLengthRaw = response.headers.get('content-length');
    if (contentLengthRaw !== null) {
      const cl = Number(contentLengthRaw);
      if (Number.isFinite(cl) && cl > this.maxBytes) {
        await response.body?.cancel().catch(() => {
        });
        throw new Error2(
          ErrorCodes.WEB_FETCH_FAILED,
          `Response body too large: ${String(cl)} bytes exceeds maxBytes (${String(this.maxBytes)}).`,
          { details: { bytes: cl, maxBytes: this.maxBytes } },
        );
      }
    }

    let body = '';
    if (response.body !== null) {
      const reader = (response.body as ReadableStream<Uint8Array>).getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        let result = await reader.read();
        while (!result.done) {
          const chunkBytes = result.value;
          if (chunkBytes.byteLength > 0) {
            total += chunkBytes.byteLength;
            if (total > this.maxBytes) {
              await reader.cancel().catch(() => {});
              throw new Error2(
                ErrorCodes.WEB_FETCH_FAILED,
                `Response body too large: ${String(total)} bytes exceeds maxBytes (${String(this.maxBytes)}).`,
                { details: { bytes: total, maxBytes: this.maxBytes } },
              );
            }
            chunks.push(chunkBytes);
          }
          result = await reader.read();
        }
      } finally {
        reader.releaseLock();
      }
      body = Buffer.concat(chunks).toString('utf8');
    }

    const actualBytes = Buffer.byteLength(body, 'utf8');
    if (actualBytes > this.maxBytes) {
      throw new Error2(
        ErrorCodes.WEB_FETCH_FAILED,
        `Response body too large: ${String(actualBytes)} bytes exceeds maxBytes (${String(this.maxBytes)}).`,
        { details: { bytes: actualBytes, maxBytes: this.maxBytes } },
      );
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    const mimeType = contentType.split(';')[0]?.trim() ?? '';
    if (mimeType === 'application/json' || mimeType.endsWith('+json')) {
      return { content: body, kind: 'passthrough' };
    }
    if (contentType.startsWith('text/plain') || contentType.startsWith('text/markdown')) {
      return { content: body, kind: 'passthrough' };
    }

    return { content: this.extractMainContent(body, finalUrl), kind: 'extracted' };
  }

  private async requestWithRedirects(
    url: string,
    signal: AbortSignal | undefined,
  ): Promise<{ response: Response; finalUrl: string }> {
    let currentUrl = url;
    let redirects = 0;
    for (;;) {
      validateFetchUrl(currentUrl);
      const init = {
        method: 'GET',
        headers: { 'User-Agent': this.userAgent },
        signal,
        redirect: 'manual',
        ...(this.dispatcher ? { dispatcher: this.dispatcher } : {}),
      };
      const response = await this.fetchImpl(currentUrl, init as unknown as RequestInit);
      if (!REDIRECT_STATUSES.has(response.status)) return { response, finalUrl: currentUrl };
      const location = response.headers.get('location');
      if (location === null) return { response, finalUrl: currentUrl };
      await response.body?.cancel().catch(() => {
      });
      if (redirects >= MAX_REDIRECT_HOPS) {
        throw new Error2(
          ErrorCodes.WEB_FETCH_FAILED,
          `Too many redirects while fetching "${url}" (limit ${String(MAX_REDIRECT_HOPS)}).`,
          { details: { url, limit: MAX_REDIRECT_HOPS } },
        );
      }
      redirects += 1;
      try {
        currentUrl = new URL(location, currentUrl).toString();
      } catch (error) {
        const printableLocation = location.slice(0, 200).replace(/(\/\/)[^/@\s]*@/g, '$1[redacted]@');
        throw new Error2(
          ErrorCodes.WEB_INVALID_URL,
          `Invalid redirect Location URL: "${printableLocation}"`,
          { details: { location: printableLocation }, cause: error },
        );
      }
    }
  }

  private extractMainContent(html: string, finalUrl: string): string {
    const sourceDoc = parseHTML(html).document;
    const baseHref = (sourceDoc.querySelector('base[href]')?.getAttribute?.('href') ?? '').trim();
    let baseUrl = finalUrl;
    if (baseHref.length > 0) {
      try {
        baseUrl = new URL(baseHref, finalUrl).href;
      } catch {
        baseUrl = finalUrl;
      }
    }
    const alerts = collectRoleTexts(sourceDoc, 'alert', 20);
    const statuses = collectRoleTexts(sourceDoc, 'status', 20);

    let root: DomElementLike | null = null;
    let title = '';
    try {
      const readerDoc = parseHTML(html).document;
      const reader = new Readability(readerDoc as unknown as ReadabilityDocument, {
        charThreshold: 0,
      });
      const article = reader.parse();
      if (article !== null && (article.textContent ?? '').trim().length > 0) {
        const articleDoc = parseHTML(article.content ?? '').document;
        root = articleDoc.querySelector('body') ?? articleDoc;
        title = (article.title ?? '').trim();
      }
    } catch {
    }

    if (root === null) {
      const fallbackDoc = parseHTML(html).document;
      root =
        fallbackDoc.querySelector('article') ??
        fallbackDoc.querySelector('main') ??
        fallbackDoc.querySelector('body') ??
        fallbackDoc;
      title = (fallbackDoc.querySelector('title')?.textContent ?? '').trim();
    }

    const bodyMarkdown = renderBlocks(Array.from(root.childNodes ?? []), baseUrl, 0)
      .filter((block) => block.trim().length > 0)
      .join('\n\n')
      .trim();
    const missingAlerts = alerts.filter((alert) => !bodyMarkdown.includes(alert));
    const missingStatuses = statuses.filter((status) => !bodyMarkdown.includes(status));

    if (bodyMarkdown.length === 0 && alerts.length === 0 && missingStatuses.length === 0) {
      throw new Error2(
        ErrorCodes.WEB_FETCH_FAILED,
        'Failed to extract meaningful content from the page. The page may require JavaScript to render.',
      );
    }

    const parts: string[] = [];
    if (title.length > 0) parts.push(`# ${title}`);
    if (missingAlerts.length > 0) {
      parts.push(`Alerts:\n${missingAlerts.map((alert) => `- ${alert}`).join('\n')}`);
    }
    if (bodyMarkdown.length > 0) parts.push(bodyMarkdown);
    if (missingStatuses.length > 0) parts.push(missingStatuses.join('\n\n'));

    return sliceOnCodePointBoundary(parts.join('\n\n').trim(), 8_000_000);
  }
}

function collapseInlineText(text: string): string {
  return text.replace(/[ \t\r\n]+/g, ' ').trim();
}

function isHiddenNode(node: DomElementLike): boolean {
  let current: DomElementLike | null | undefined = node;
  while (current !== null && current !== undefined) {
    if (current.nodeType === 1) {
      if (current.hasAttribute?.('hidden') === true) return true;
      if (current.getAttribute?.('aria-hidden')?.toLowerCase() === 'true') return true;
      const style = current.getAttribute?.('style') ?? '';
      if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)) return true;
    }
    current = current.parentNode;
  }
  return false;
}

function collectRoleTexts(
  document: DomElementLike,
  role: string,
  limit: number,
): string[] {
  const texts: string[] = [];
  for (const el of Array.from(document.querySelectorAll(`[role="${role}"]`))) {
    if (isHiddenNode(el)) continue;
    const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (text.length === 0) continue;
    const clipped = sliceOnCodePointBoundary(text, 500);
    if (!texts.includes(clipped)) texts.push(clipped);
    if (texts.length >= limit) break;
  }
  return texts;
}

function renderInlineContent(el: DomElementLike, baseUrl: string, depth: number): string {
  if (depth > MAX_RENDER_DEPTH) return '';
  const parts: string[] = [];
  for (const child of Array.from(el.childNodes ?? [])) {
    if (child.nodeType === 3) {
      parts.push(child.data ?? '');
      continue;
    }
    if (child.nodeType !== 1) continue;
    const tag = (child.tagName ?? '').toLowerCase();
    if (SKIP_TAGS.has(tag) || isHiddenNode(child)) continue;
    if (tag === 'br') {
      parts.push(' ');
      continue;
    }
    if (BLOCK_TAGS.has(tag)) {
      const block = renderBlockElement(child, tag, baseUrl, depth + 1);
      if (block.length > 0) parts.push(`\n${block}\n`);
      continue;
    }
    parts.push(renderInlineElement(child, tag, baseUrl, depth + 1));
  }
  return parts.join('');
}

function renderInlineElement(
  el: DomElementLike,
  tag: string,
  baseUrl: string,
  depth: number,
): string {
  if (tag !== 'a') return renderInlineContent(el, baseUrl, depth);
  const text = collapseInlineText(renderInlineContent(el, baseUrl, depth));
  const href = (el.getAttribute?.('href') ?? '').trim();
  const lowerHref = href.toLowerCase();
  if (
    href.length === 0 ||
    href.startsWith('#') ||
    NON_CONTENT_LINK_SCHEMES.some((scheme) => lowerHref.startsWith(scheme))
  ) {
    return text;
  }
  let absoluteUrl: string;
  try {
    absoluteUrl = new URL(href, baseUrl).href;
  } catch {
    return text;
  }
  const escapedUrl = absoluteUrl
    .replace(/\\/g, '\\\\')
    .replace(/([()])/g, '\\$1')
    .replace(/\s+/g, '%20');
  const escapedText = text.replace(/\[/g, '\\[').replace(/\]/g, '\\]');
  return escapedText.length > 0 ? `[${escapedText}](${escapedUrl})` : '';
}

function renderBlocks(
  nodes: readonly DomElementLike[],
  baseUrl: string,
  depth: number,
): string[] {
  if (depth > MAX_RENDER_DEPTH) return [];
  const blocks: string[] = [];
  let inlineBuf = '';
  const flush = (): void => {
    const text = collapseInlineText(inlineBuf);
    if (text.length > 0) blocks.push(text);
    inlineBuf = '';
  };

  for (const node of nodes) {
    if (node.nodeType === 3) {
      inlineBuf += node.data ?? '';
      continue;
    }
    if (node.nodeType !== 1) continue;
    const tag = (node.tagName ?? '').toLowerCase();
    if (SKIP_TAGS.has(tag) || isHiddenNode(node)) continue;
    if (tag === 'br') {
      flush();
      continue;
    }
    if (BLOCK_TAGS.has(tag)) {
      flush();
      const block = renderBlockElement(node, tag, baseUrl, depth + 1);
      if (block.length > 0) blocks.push(block);
    } else {
      inlineBuf += renderInlineElement(node, tag, baseUrl, depth + 1);
    }
  }
  flush();
  return blocks;
}

function renderBlockElement(
  el: DomElementLike,
  tag: string,
  baseUrl: string,
  depth: number,
): string {
  if (tag === 'pre') return renderPre(el);
  if (tag === 'table') return renderTable(el, baseUrl, depth);
  if (tag === 'hr') return '---';
  if (tag === 'li') {
    const text = collapseInlineText(renderInlineContent(el, baseUrl, depth));
    return text.length > 0 ? `- ${text}` : '';
  }
  if (tag.length === 2 && tag.startsWith('h') && tag[1]! >= '1' && tag[1]! <= '6') {
    const text = collapseInlineText(renderInlineContent(el, baseUrl, depth));
    return text.length > 0 ? `${'#'.repeat(Number(tag[1]))} ${text}` : '';
  }
  if (tag === 'details' && el.hasAttribute?.('open') !== true) {
    const summaries = Array.from(el.childNodes ?? []).filter(
      (child) => child.nodeType === 1 && (child.tagName ?? '').toLowerCase() === 'summary',
    );
    return renderBlocks(summaries, baseUrl, depth).join('\n\n');
  }
  const children = renderBlocks(Array.from(el.childNodes ?? []), baseUrl, depth);
  const separator = tag === 'ul' || tag === 'ol' ? '\n' : '\n\n';
  return children.join(separator);
}

function renderPre(el: DomElementLike): string {
  const raw = (el.textContent ?? '').replace(/^\r?\n+/, '').replace(/[ \t\r\n]+$/, '');
  if (raw.length === 0) return '';
  const tickRuns = raw.match(/`+/g) ?? [];
  const maxTick = tickRuns.reduce((max, run) => Math.max(max, run.length), 0);
  const fence = '`'.repeat(Math.max(3, maxTick + 1));
  const codeClass = el.querySelector('code')?.getAttribute?.('class') ?? '';
  const lang = /\blanguage-([\w+-]+)/.exec(codeClass)?.[1] ?? '';
  return `${fence}${lang}\n${raw}\n${fence}`;
}

function collectTableRows(el: DomElementLike): DomElementLike[] {
  const rows: DomElementLike[] = [];
  for (const child of Array.from(el.childNodes ?? [])) {
    if (child.nodeType !== 1) continue;
    const tag = (child.tagName ?? '').toLowerCase();
    if (tag === 'table') continue;
    if (tag === 'tr') rows.push(child);
    else rows.push(...collectTableRows(child));
  }
  return rows;
}

function collectRowCells(row: DomElementLike): DomElementLike[] {
  const cells: DomElementLike[] = [];
  for (const child of Array.from(row.childNodes ?? [])) {
    if (child.nodeType !== 1) continue;
    const tag = (child.tagName ?? '').toLowerCase();
    if (tag === 'table' || tag === 'tr') continue;
    if (tag === 'th' || tag === 'td') cells.push(child);
    else cells.push(...collectRowCells(child));
  }
  return cells;
}

function isCellSpanning(cell: DomElementLike): boolean {
  const colspan = (cell.getAttribute?.('colspan') ?? '').trim();
  const rowspan = (cell.getAttribute?.('rowspan') ?? '').trim();
  return (colspan !== '' && colspan !== '1') || (rowspan !== '' && rowspan !== '1');
}

function renderTable(el: DomElementLike, baseUrl: string, depth: number): string {
  const rowElements = collectTableRows(el);
  const cellGroups = rowElements.map((row) => collectRowCells(row));
  const hasSpan = cellGroups.some((cells) => cells.some(isCellSpanning));
  const rows = cellGroups
    .map((cells) =>
      cells.map((cell) => {
        const text = renderBlocks(
          Array.from(cell.childNodes ?? []),
          baseUrl,
          depth + 1,
        ).join('\n');
        return text.includes('\n') ? text : text.replace(/(?<!\\)\|/g, '\\|');
      }),
    )
    .filter((row) => row.some((cell) => cell.length > 0));

  if (rows.length === 0) return '';
  const columnCount = rows[0]!.length;
  const rectangular = columnCount > 0 && rows.every((row) => row.length === columnCount);
  const singleLine = rows.every((row) => row.every((cell) => !cell.includes('\n')));
  if (!hasSpan && rectangular && singleLine) {
    const header = rows[0]!;
    const lines = [
      `| ${header.join(' | ')} |`,
      `| ${header.map(() => '---').join(' | ')} |`,
      ...rows.slice(1).map((row) => `| ${row.join(' | ')} |`),
    ];
    return lines.join('\n');
  }
  return rows
    .map((row) => row.join(' | '))
    .filter((line) => line.trim().length > 0)
    .join('\n');
}

export function validateFetchUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error2(ErrorCodes.WEB_INVALID_URL, `Invalid URL: "${url}"`, { details: { url } });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error2(
      ErrorCodes.WEB_INVALID_URL,
      `Unsupported URL scheme "${parsed.protocol}" — only http(s) allowed.`,
      { details: { url, protocol: parsed.protocol } },
    );
  }
}
