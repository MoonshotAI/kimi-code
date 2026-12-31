import type { LlmErrorMessage, LlmRemoteErrorMessage } from '#/llm/response';

const MAX_ERROR_BODY_SUMMARY_CHARS = 300;
const SDK_NO_BODY_TEXT = 'status code (no body)';

function htmlTitle(text: string): string {
  return /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text)?.[1]?.trim() ?? '';
}

export function sanitizeStatusErrorMessage(message: string): string {
  const title = htmlTitle(message);
  return (title.length > 0 ? title : message).replaceAll('\r', '');
}

export function isMarkup(text: string): boolean {
  return text.trimStart().startsWith('<');
}

export function summarizeErrorBody(body: string): string {
  const text = (isMarkup(body) ? htmlTitle(body) : body).replaceAll(/\s+/g, ' ').trim();
  const chars = Array.from(text);
  return chars.length > MAX_ERROR_BODY_SUMMARY_CHARS
    ? `${chars.slice(0, MAX_ERROR_BODY_SUMMARY_CHARS - 1).join('')}…`
    : text;
}

export function summarizeUnparsedErrorBody(sdkMessage: string): string {
  const body = sdkMessage.replace(/^\d+ /, '');
  return body === SDK_NO_BODY_TEXT ? '' : summarizeErrorBody(body);
}

export function errorStatusCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const record = error as Record<string, unknown>;
  const status = record['status'] ?? record['statusCode'];
  return typeof status === 'number' ? status : undefined;
}

export function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === 'string' && code.length > 0 ? code : undefined;
}

export class SyntaxRequestFormatError extends Error {
  toLlmErrorMessage(): LlmErrorMessage<'syntax'> {
    return { kind: 'syntax', code: 'request_format', message: this.message };
  }
}

export class InsufficientOutputBudgetError extends SyntaxRequestFormatError {
  constructor(message: string, readonly maxInputTokens: number) {
    super(message);
  }

  override toLlmErrorMessage(): LlmErrorMessage<'syntax'> {
    return { kind: 'syntax', code: 'insufficient_output_budget', maxInputTokens: this.maxInputTokens, message: this.message };
  }
}

export function toLlmSyntaxErrorMessage(error: unknown): LlmErrorMessage<'syntax'> {
  if (error instanceof SyntaxRequestFormatError) {
    return error.toLlmErrorMessage();
  }
  return {
    kind: 'syntax',
    code: 'internal',
    message: error instanceof Error ? error.message : String(error),
  };
}

type ThinkingConfigErrorCode =
  | 'thinking-unsupported'
  | 'thinking-cannot-disable'
  | 'off-needs-offeffort'
  | 'effort-unsupported';

export class ThinkingConfigError extends SyntaxRequestFormatError {
  readonly code: ThinkingConfigErrorCode;

  constructor(code: ThinkingConfigErrorCode, message: string) {
    super(message);
    this.name = 'ThinkingConfigError';
    this.code = code;
  }

  override toLlmErrorMessage(): LlmErrorMessage<'syntax'> {
    return { kind: 'syntax', code: 'thinking_config', message: this.message };
  }
}

export function unresolvedMediaRefError(ref: string): SyntaxRequestFormatError {
  return new SyntaxRequestFormatError(
    `Unresolved media reference '${ref}': messages must be lowered before encoding`,
  );
}

export function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') return true;
  if (error instanceof Error && error.name === 'AbortError') return true;
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as object).constructor?.name === 'APIUserAbortError'
  );
}

function abortErrorMessage(error: unknown): string {
  if (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as { message?: unknown }).message === 'string'
  ) {
    return (error as { message: string }).message;
  }
  return 'The operation was aborted.';
}

export function errorText(error: unknown): string {
  try {
    return error instanceof Error ? error.message : String(error);
  } catch {
    return 'unprintable error';
  }
}

export function toLlmErrorMessage(error: unknown): LlmRemoteErrorMessage {
  try {
    if (isAbortError(error)) {
      return { kind: 'abort', message: abortErrorMessage(error), retryable: false };
    }
  } catch {
    const code =
    typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : undefined;
  const cause =
    typeof error === 'object' && error !== null
      ? (error as { cause?: unknown }).cause
      : undefined;
  const causeCode =
    typeof cause === 'object' && cause !== null && typeof (cause as { code?: unknown }).code === 'string'
      ? (cause as { code: string }).code
      : undefined;
  return {
    kind: 'unknown',
    message: cause instanceof Error ? cause.message : errorText(error),
    retryable: false,
    code: code ?? causeCode,
    name: error instanceof Error ? error.name : undefined,
  };
  }
  const code =
    typeof error === 'object' && error !== null && typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : undefined;
  const cause =
    typeof error === 'object' && error !== null
      ? (error as { cause?: unknown }).cause
      : undefined;
  const causeCode =
    typeof cause === 'object' && cause !== null && typeof (cause as { code?: unknown }).code === 'string'
      ? (cause as { code: string }).code
      : undefined;
  return {
    kind: 'unknown',
    message: cause instanceof Error ? cause.message : errorText(error),
    retryable: false,
    code: code ?? causeCode,
    name: error instanceof Error ? error.name : undefined,
  };
}
