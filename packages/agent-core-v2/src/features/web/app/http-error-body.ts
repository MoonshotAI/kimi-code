import { Parser } from 'htmlparser2';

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
  readonly errorType?: string;
  readonly rawErrorBody?: { readonly text: string; readonly truncated: boolean };
}

const SERVICE_ERROR_GUIDANCE: Readonly<Record<string, string>> = {
  websearch_audit_failed: 'The request was rejected by safety review; try a different query or URL instead of retrying.',
  permission_denied_error: 'Your plan does not include this capability; restore plan access instead of retrying.',
  exceeded_current_quota_error: 'Quota is exhausted; wait for reset or add quota instead of retrying.',
  rate_limit_reached_error: 'Rate limit reached; retry after a short backoff.',
  bad_gateway_error: 'Upstream or gateway authentication failed; this is unrelated to your API key.',
  websearch_invalid_argument: 'Invalid URL or parameters; fix the request instead of retrying.',
  invalid_request_error: 'Invalid request; check the parameters instead of retrying.',
};

function parseServiceError(raw: string): { type?: string; message?: string } | undefined {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const error = (parsed as Record<string, unknown>)['error'];
  if (typeof error !== 'object' || error === null || Array.isArray(error)) return undefined;
  const record = error as Record<string, unknown>;
  const type = typeof record['type'] === 'string' ? record['type'] : undefined;
  const message = typeof record['message'] === 'string' && record['message'].trim().length > 0
    ? record['message'].trim()
    : undefined;
  if (type === undefined && message === undefined) return undefined;
  return { ...(type === undefined ? {} : { type }), ...(message === undefined ? {} : { message }) };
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
  const rawErrorBody = { text: body.text, truncated: body.truncated };
  const contentType = (response.headers.get('content-type') ?? 'unknown').slice(0, 200);
  const serviceError = parseServiceError(body.text);
  const baseText = serviceError?.message ?? cleanHttpErrorText(body.text, contentType, body.truncated);
  const guidance = serviceError?.type === undefined ? undefined : SERVICE_ERROR_GUIDANCE[serviceError.type];
  const cleaned = guidance === undefined || baseText.length === 0 ? baseText : `${baseText}\n${guidance}`;
  const errorType = serviceError?.type === undefined ? {} : { errorType: serviceError.type };
  if (cleaned.length === 0) {
    const detail = body.bytesRead === 0
      ? ''
      : `Binary or unreadable error response (${contentType || 'unknown'}, ${String(body.bytesRead)} bytes${body.truncated ? ', truncated' : ''})`;
    return {
      text: detail,
      ...errorType,
      rawErrorBody,
      message: joinErrorDetail(httpPrefix, detail),
    };
  }
  if (cleaned.length <= INLINE_ERROR_TEXT_MAX_CHARS) {
    const truncation = body.truncated ? `\n[response truncated after ${String(body.bytesRead)} bytes]` : '';
    return {
      text: cleaned,
      ...errorType,
      ...(body.truncated ? { rawErrorBody } : {}),
      message: joinErrorDetail(httpPrefix, `${cleaned}${truncation}`),
    };
  }
  const head = cleaned.slice(0, PREVIEW_HEAD_CHARS);
  const tail = cleaned.slice(-PREVIEW_TAIL_CHARS);
  const omitted = cleaned.length - head.length - tail.length;
  const text = `${head}\n[... ${String(omitted)} characters omitted ...]\n${tail}`;
  const truncation = body.truncated ? `\n[response truncated after ${String(body.bytesRead)} bytes]` : '';
  return {
    text,
    ...errorType,
    rawErrorBody,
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

function cleanHttpErrorText(raw: string, contentType: string, truncated: boolean): string {
  if (/text\/html|application\/xhtml\+xml/i.test(contentType) || /^\s*(?:<!doctype|<html)\b/i.test(raw)) {
    const fallback = textFromErrorHtml(raw, truncated);
    return fallback.length > 0 ? fallback : `(HTML error response without extractable text; Content-Type: ${contentType.slice(0, 200)})`;
  }
  return raw.trim();
}

function textFromErrorHtml(raw: string, truncated: boolean): string {
  let text = '';
  let ignoredDepth = 0;
  const parser = new Parser({
    onopentag(name) {
      if (ignoredDepth > 0 || ['script', 'style', 'noscript', 'svg'].includes(name)) ignoredDepth += 1;
    },
    ontext(value) {
      if (ignoredDepth === 0) text += value;
    },
    onclosetag() {
      if (ignoredDepth > 0) ignoredDepth -= 1;
    },
  }, { recognizeSelfClosing: true, lowerCaseTags: true });
  parser.write(raw);
  if (!truncated) parser.end();
  return text.replace(/\s+/g, ' ').trim();
}

function joinErrorDetail(prefix: string, detail: string): string {
  return detail.length === 0 ? prefix : `${prefix}\n\n${detail}`;
}
