export interface MarketCardArtifact {
  workspaceId: string;
  cardId: string;
  runId: string;
  title: string;
}

const marketId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function nonblank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function parseMarketCardArtifact(toolName: string, output: readonly string[]): MarketCardArtifact | undefined {
  if ((toolName !== 'CreateMarketCard' && toolName !== 'RefreshMarketCard') || output.length !== 1) return undefined;
  try {
    const value: unknown = JSON.parse(output[0]!);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const fields = value as Record<string, unknown>;
    if (fields.schema_version !== 1 || fields.kind !== 'market_card'
      || !nonblank(fields.workspace_id) || !nonblank(fields.card_id)
      || !nonblank(fields.run_id) || !marketId.test(fields.card_id) || !marketId.test(fields.run_id) || !nonblank(fields.title)) return undefined;
    return { workspaceId: fields.workspace_id, cardId: fields.card_id, runId: fields.run_id, title: fields.title };
  } catch {
    return undefined;
  }
}
