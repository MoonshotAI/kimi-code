export type MarketCardState = 'running' | 'success' | 'empty' | 'invalid' | 'error' | 'interrupted';

export type MarketAdjustment = 'unadjusted' | 'forward' | 'backward';

export interface MarketSecurityBinding {
  securityCode: string;
  marketTimezone: string;
  currency: string;
  unit: string;
  adjustment: MarketAdjustment;
  adapterId: string;
  dataSourceName: string;
  actualSource: string;
}

export interface MarketCardIdentity {
  schemaVersion: 1;
  cardId: string;
  workspaceId: string;
  title: string;
  createdAt: string;
  creationKey: string;
  binding: MarketSecurityBinding;
  sourceSessionId?: string;
}

export interface MarketQuote {
  securityCode: string;
  tradeDate: string;
  close: string;
  currency: string;
  unit: string;
  adjustment: MarketAdjustment;
  actualSource: string;
  finalized: true;
}

export interface MarketCardRun {
  runId: string;
  idempotencyKey: string;
  requestedDate: string;
  startedAt: string;
  finishedAt?: string;
  state: MarketCardState;
  queryParameters: Readonly<Record<string, unknown>>;
  pluginToolCallId?: string;
  providerRequestId?: string;
  error?: string;
}

export interface MarketCardSuccess {
  runId: string;
  quote: MarketQuote;
  refreshedAt: string;
}

export type MarketCardView = Pick<MarketCardIdentity, 'cardId' | 'workspaceId'> & (
  | { identity: MarketCardIdentity; lastAttempt?: MarketCardRun; lastSuccess?: MarketCardSuccess; integrityError?: never }
  | { identity?: MarketCardIdentity; lastAttempt?: never; lastSuccess?: never; integrityError: string }
);

export type MarketArtifactKind = 'raw' | 'table' | 'response';

export interface MarketArtifact {
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
}

export interface CreateMarketCardInput {
  securityCode: string;
  requestedDate: string;
  adjustment: MarketAdjustment;
  title?: string;
  idempotencyKey: string;
  sourceSessionId?: string;
}

export interface MarketRunAccepted {
  runId: string;
  card: MarketCardView;
}

export type MarketRunCompletion = Pick<MarketCardRun, 'runId' | 'queryParameters' | 'pluginToolCallId' | 'providerRequestId'> & {
  finishedAt: string;
} & (
  | { state: 'success'; quote: MarketQuote; artifacts: Readonly<Record<MarketArtifactKind, MarketArtifact>>; error?: never }
  | ({
    quote?: never;
    artifacts?: Readonly<Partial<Record<'raw' | 'response', MarketArtifact>> & { table?: never }>;
  } & (
    | { state: 'empty'; error?: string }
    | { state: 'invalid' | 'error' | 'interrupted'; error: string }
  ))
);

export interface MarketFieldEvidence {
  kind: 'record' | 'verified-contract';
  reference: string;
}

export interface MarketQuoteCandidate {
  securityCode?: string | null;
  tradeDate?: string | null;
  close?: string | null;
  currency?: string | null;
  unit?: string | null;
  adjustment?: string | null;
  actualSource?: string | null;
  finalized: boolean;
  evidence?: Readonly<Partial<Record<keyof MarketQuote, MarketFieldEvidence | null>>>;
}

export type MarketQuoteValidation =
  | { kind: 'success'; quote: MarketQuote }
  | { kind: 'empty' }
  | { kind: 'invalid'; reason: string };

export interface MarketSourceResponse {
  rawCsv: Uint8Array;
  candidates: readonly MarketQuoteCandidate[];
  responseText: string;
  queryParameters: Readonly<Record<string, unknown>>;
  pluginToolCallId?: string;
  providerRequestId?: string;
}
