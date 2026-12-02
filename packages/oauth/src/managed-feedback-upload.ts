import { feedbackActionUrl, kimiCodeFeedbackUrl, postFeedbackJson, type FeedbackRequestOptions } from './managed-feedback';

export interface CreateFeedbackUploadUrlBody {
  readonly file_hash: string;
  readonly file_name: string;
  readonly file_size: number;
  readonly feedback_id: number;
}

export interface FeedbackUploadPart {
  readonly part_number: number;
  readonly url: string;
  readonly method: string;
  readonly size: number;
}

export interface CreateFeedbackUploadUrlResponse {
  readonly upload_id: number;
  readonly parts: readonly FeedbackUploadPart[];
}

export interface CompleteFeedbackUploadPart {
  readonly part_number: number;
  readonly etag: string;
}

export interface CompleteFeedbackUploadBody {
  readonly upload_id: number;
  readonly parts: readonly CompleteFeedbackUploadPart[];
}

export interface FetchFeedbackUploadError {
  readonly kind: 'error';
  readonly status?: number;
  readonly message: string;
  readonly cause?: unknown;
}

export interface FetchCompleteFeedbackUploadOk {
  readonly kind: 'ok';
}

export type FetchCreateFeedbackUploadUrlResult =
  | ({ readonly kind: 'ok' } & CreateFeedbackUploadUrlResponse)
  | FetchFeedbackUploadError;

export type FetchCompleteFeedbackUploadResult =
  | FetchCompleteFeedbackUploadOk
  | FetchFeedbackUploadError;

export function kimiCodeFeedbackUploadUrl(baseUrl?: string): string {
  return feedbackActionUrl(kimiCodeFeedbackUrl(baseUrl), 'upload_url');
}

export function kimiCodeFeedbackUploadCompleteUrl(baseUrl?: string): string {
  return feedbackActionUrl(kimiCodeFeedbackUrl(baseUrl), 'upload_complete');
}

export const FEEDBACK_COMPLETE_TIMEOUT_MS = 60_000;

export async function fetchCreateFeedbackUploadUrl(
  accessToken: string,
  body: CreateFeedbackUploadUrlBody,
  opts: FeedbackRequestOptions & { baseUrl?: string; feedbackUrl?: string } = {},
): Promise<FetchCreateFeedbackUploadUrlResult> {
  const url =
    opts.feedbackUrl === undefined
      ? kimiCodeFeedbackUploadUrl(opts.baseUrl)
      : feedbackActionUrl(opts.feedbackUrl, 'upload_url');
  const result = await postFeedbackJson(url, accessToken, body, opts, 'upload');
  if (result.kind === 'error') return result;
  const parsed = readUpload(result.payload);
  if (parsed === undefined) {
    return { kind: 'error', message: 'Feedback upload request failed: missing upload id or parts.' };
  }
  return { kind: 'ok', upload_id: parsed.uploadId, parts: parsed.parts };
}

export async function fetchCompleteFeedbackUpload(
  accessToken: string,
  body: CompleteFeedbackUploadBody,
  opts: FeedbackRequestOptions & { baseUrl?: string; feedbackUrl?: string } = {},
): Promise<FetchCompleteFeedbackUploadResult> {
  const url =
    opts.feedbackUrl === undefined
      ? kimiCodeFeedbackUploadCompleteUrl(opts.baseUrl)
      : feedbackActionUrl(opts.feedbackUrl, 'upload_complete');
  const result = await postFeedbackJson(url, accessToken, body, { timeoutMs: FEEDBACK_COMPLETE_TIMEOUT_MS, ...opts }, 'upload');
  if (result.kind === 'error') return result;
  return { kind: 'ok' };
}

function readUpload(
  payload: unknown,
): { readonly uploadId: number; readonly parts: FeedbackUploadPart[] } | undefined {
  const upload = readRecord(payload, 'upload');
  if (typeof upload !== 'object' || upload === null) return undefined;
  const record = upload as Record<string, unknown>;
  const uploadId = readNumberField(record, 'id');
  const partsRaw = record['parts'];
  if (!Array.isArray(partsRaw) || partsRaw.length === 0) return undefined;
  const parts: FeedbackUploadPart[] = [];
  for (const item of partsRaw) {
    const part = readPart(item);
    if (part === undefined) return undefined;
    parts.push(part);
  }
  return uploadId === undefined ? undefined : { uploadId, parts };
}

function readPart(item: unknown): FeedbackUploadPart | undefined {
  if (typeof item !== 'object' || item === null) return undefined;
  const record = item as Record<string, unknown>;
  const partNumber = readNumberField(record, 'part_number');
  const url = readStringField(record, 'url');
  const size = readNumberField(record, 'size');
  if (partNumber === undefined || url === undefined || size === undefined) return undefined;
  return { part_number: partNumber, url, method: readStringField(record, 'method') ?? 'PUT', size };
}

function readRecord(payload: unknown, key: string): unknown {
  if (typeof payload !== 'object' || payload === null) return undefined;
  return (payload as Record<string, unknown>)[key];
}

function readNumberField(payload: unknown, key: string): number | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

function readStringField(payload: unknown, key: string): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
