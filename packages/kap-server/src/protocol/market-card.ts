import type { MarketSecurityBinding, MarketCardIdentity, MarketQuote, MarketCardRun, MarketCardSuccess, MarketCardView, MarketRunAccepted } from '@moonshot-ai/agent-core-v2';

export function toWireMarketBinding(value: MarketSecurityBinding) {
  return {
    security_code: value.securityCode,
    market_timezone: value.marketTimezone,
    currency: value.currency,
    unit: value.unit,
    adjustment: value.adjustment,
    adapter_id: value.adapterId,
    data_source_name: value.dataSourceName,
    actual_source: value.actualSource,
  };
}

export function toWireMarketIdentity(value: MarketCardIdentity) {
  return {
    schema_version: value.schemaVersion,
    card_id: value.cardId,
    workspace_id: value.workspaceId,
    title: value.title,
    created_at: value.createdAt,
    creation_key: value.creationKey,
    binding: toWireMarketBinding(value.binding),
    source_session_id: value.sourceSessionId,
  };
}

export function toWireMarketQuote(value: MarketQuote) {
  return {
    security_code: value.securityCode,
    trade_date: value.tradeDate,
    close: value.close,
    currency: value.currency,
    unit: value.unit,
    adjustment: value.adjustment,
    actual_source: value.actualSource,
    finalized: value.finalized,
  };
}

export function toWireMarketCardRun(value: MarketCardRun) {
  return {
    run_id: value.runId,
    idempotency_key: value.idempotencyKey,
    requested_date: value.requestedDate,
    started_at: value.startedAt,
    finished_at: value.finishedAt,
    state: value.state,
    query_parameters: value.queryParameters,
    plugin_tool_call_id: value.pluginToolCallId,
    provider_request_id: value.providerRequestId,
    error: value.error,
  };
}

export function toWireMarketSuccess(value: MarketCardSuccess) {
  return {
    run_id: value.runId,
    quote: toWireMarketQuote(value.quote),
    refreshed_at: value.refreshedAt,
  };
}

export function toWireMarketCard(value: MarketCardView) {
  return {
    card_id: value.cardId,
    workspace_id: value.workspaceId,
    identity: value.identity && toWireMarketIdentity(value.identity),
    last_attempt: value.lastAttempt && toWireMarketCardRun(value.lastAttempt),
    last_success: value.lastSuccess && toWireMarketSuccess(value.lastSuccess),
    integrity_error: value.integrityError,
  };
}

export function toWireMarketRunAccepted(value: MarketRunAccepted) {
  return {
    run_id: value.runId,
    card: toWireMarketCard(value.card),
  };
}
