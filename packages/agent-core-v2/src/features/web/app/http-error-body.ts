import { parseHTML as rawParseHTML } from 'linkedom';

interface ErrorDocument {
  readonly body?: { readonly textContent: string | null } | null;
  readonly textContent: string | null;
  querySelector(selector: string): { readonly textContent: string | null } | null;
  querySelectorAll(selector: string): Iterable<{ remove(): void }>;
}

const parseHTML = rawParseHTML as unknown as (html: string) => { document: ErrorDocument };

export const ERROR_BODY_MAX_BYTES = 64 * 1024;
export const INLINE_ERROR_TEXT_MAX_CHARS = 2_000;
export const PREVIEW_HEAD_CHARS = 1_200;
export const PREVIEW_TAIL_CHARS = 300;

export interface BoundedResponseText {
  readonly text: string;
  readonly bytesRead: number;
  readonly truncated: boolean;
}

export interface HttpErrorBody {
  readonly text: string;
  readonly rawErrorBody?: { readonly text: string; readonly truncated: boolean };
}

export async function readBoundedResponseText(
  response: Response,
  maxBytes = ERROR_BODY_MAX_BYTES,
): Promise<BoundedResponseText> {
  if (response.body === null) return { text: '', bytesRead: 0, truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;
  let truncated = false;
  let readFailed = false;
  try {
    while (bytesRead <= maxBytes) {
      const result = await readChunk(reader).catch(() => {
        readFailed = true;
        return undefined;
      });
      if (result === undefined || result.done || result.value === undefined) break;
      const remaining = maxBytes - bytesRead;
      chunks.push(result.value.subarray(0, remaining));
      bytesRead += Math.min(remaining, result.value.byteLength);
      if (result.value.byteLength > remaining) {
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  let decoder: InstanceType<typeof TextDecoder>;
  try {
    decoder = new TextDecoder(responseCharset(response.headers.get('content-type')));
  } catch {
    decoder = new TextDecoder('utf-8');
  }
  let text = decoder.decode(Buffer.concat(chunks, bytesRead));
  if (truncated && text.endsWith('\uFFFD')) text = text.slice(0, -1);
  return { text, bytesRead, truncated: truncated || readFailed };
}

async function readChunk(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<{
  done: boolean;
  value?: Uint8Array;
}> {
  return reader.read();
}

export async function readHttpErrorBody(
  response: Response,
  prefix?: string,
): Promise<HttpErrorBody & { readonly message: string }> {
  const httpPrefix = prefix ?? `HTTP ${String(response.status)}${response.statusText.length > 0 ? ` ${response.statusText.slice(0, 200)}` : ''}`;
  const body = await readBoundedResponseText(response);
  const contentType = (response.headers.get('content-type') ?? 'unknown').slice(0, 200);
  const cleaned = cleanHttpErrorText(body.text, contentType);
  if (cleaned.length === 0) {
    const detail = body.bytesRead === 0
      ? ''
      : `Binary or unreadable error response (${contentType || 'unknown'}, ${String(body.bytesRead)} bytes${body.truncated ? ', truncated' : ''})`;
    return { text: detail, message: joinErrorDetail(httpPrefix, detail) };
  }
  if (cleaned.length <= INLINE_ERROR_TEXT_MAX_CHARS) {
    const truncation = body.truncated ? `\n[response truncated after ${String(body.bytesRead)} bytes]` : '';
    return { text: cleaned, message: joinErrorDetail(httpPrefix, `${cleaned}${truncation}`) };
  }
  const head = cleaned.slice(0, PREVIEW_HEAD_CHARS);
  const tail = cleaned.slice(-PREVIEW_TAIL_CHARS);
  const omitted = cleaned.length - head.length - tail.length;
  const text = `${head}\n[... ${String(omitted)} characters omitted ...]\n${tail}`;
  const truncation = body.truncated ? `\n[response truncated after ${String(body.bytesRead)} bytes]` : '';
  return {
    text,
    rawErrorBody: { text: body.text, truncated: body.truncated },
    message: joinErrorDetail(httpPrefix, `${text}${truncation}`),
  };
}

export function boundedHttpErrorDetail(body: HttpErrorBody, maxChars = INLINE_ERROR_TEXT_MAX_CHARS): string {
  if (body.text.length <= maxChars) return body.text;
  return `${body.text.slice(0, maxChars)}\n[error detail truncated, ${String(body.text.length)} chars read]`;
}

function responseCharset(contentType: string | null): string {
  const charset = /;\s*charset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;\s]*))/i.exec(contentType ?? '');
  return (charset?.[1] ?? charset?.[2] ?? charset?.[3])?.trim() || 'utf-8';
}

function cleanHttpErrorText(raw: string, contentType: string): string {
  if (/text\/html|application\/xhtml\+xml/i.test(contentType) || /^\s*(?:<!doctype|<html)\b/i.test(raw)) {
    try {
      const { document } = parseHTML(raw);
      const elements = document.querySelectorAll('script, style, noscript, svg');
      for (const element of elements) element.remove();
      const title = document.querySelector('title')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
      const text = (document.body?.textContent ?? document.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (text.length > 0) return title.length > 0 ? `${title} — ${text}` : text;
    } catch {
    }
    const fallback = raw
      .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return fallback.length > 0 ? fallback : `(HTML error response without extractable text; Content-Type: ${contentType.slice(0, 200)})`;
  }
  return raw.trim();
}

function joinErrorDetail(prefix: string, detail: string): string {
  return detail.length === 0 ? prefix : `${prefix}\n\n${detail}`;
}
