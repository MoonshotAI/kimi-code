export interface FetchedProviderModel {
  id: string;
  ownedBy?: string;
}

export type FetchModelsErrorKind =
  "auth" | "notFound" | "network" | "timeout" | "parse" | "http" | "tooLarge";

export type FetchProviderModelsResult =
  | { ok: true; models: FetchedProviderModel[] }
  | { ok: false; kind: FetchModelsErrorKind; status?: number; detail?: string };

export interface FetchProviderModelsInput {
  type: string;
  baseUrl: string;
  apiKey?: string;
  providerId?: string;
  caCert?: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export const FETCH_MODELS_TIMEOUT_MS = 15000;
export const FETCH_MODELS_MAX_TIMEOUT_MS = 30000;
export const FETCH_MODELS_MAX_BODY_BYTES = 2 * 1024 * 1024;
