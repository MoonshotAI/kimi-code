import { registerAgentToolService } from '#/agent/toolRegistry/toolContribution';
import { marketDataErrorMessage } from '#/app/marketCards/kimiDatasource';
import { IMarketCardService } from '#/app/marketCards/marketCardService';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';
import { literalRulePattern } from '#/tool/rule-match';
import type { ToolExecution } from '#/tool/toolContract';

import { marketCardToolKey, marketCardToolResult } from './marketCardToolResult';
import { IRefreshMarketCardTool, RefreshMarketCardInputSchema, type RefreshMarketCardInput } from './refresh-market-card';
import DESCRIPTION from './refresh-market-card.md?raw';

export class RefreshMarketCardTool implements IRefreshMarketCardTool {
  declare readonly _serviceBrand: undefined;

  readonly name = 'RefreshMarketCard';
  readonly description = DESCRIPTION;
  readonly parameters = toInputJsonSchema(RefreshMarketCardInputSchema);

  constructor(
    @ISessionContext private readonly session: ISessionContext,
    @IMarketCardService private readonly cards: IMarketCardService,
  ) {}

  resolveExecution(args: RefreshMarketCardInput): ToolExecution {
    const parsed = RefreshMarketCardInputSchema.safeParse(args);
    if (!parsed.success) {
      return { isError: true, output: 'Invalid market card input. Provide the exact saved card ID.' };
    }
    const { card_id } = parsed.data;
    const summary = `Refresh market card ${card_id}`;
    return {
      description: summary,
      display: { kind: 'generic', summary, detail: parsed.data },
      approvalRule: literalRulePattern(this.name, card_id),
      execute: async ({ toolCallId, signal }) => {
        signal.throwIfAborted();
        const { sessionId, workspaceId } = this.session;
        try {
          const accepted = await this.cards.refresh(workspaceId, card_id, { idempotencyKey: marketCardToolKey(sessionId, toolCallId) }, signal);
          return marketCardToolResult(workspaceId, accepted);
        } catch (error) {
          signal.throwIfAborted();
          return { isError: true, output: marketDataErrorMessage(error) ?? 'The market card could not be refreshed. Check that it belongs to the current workspace.' };
        }
      },
    };
  }
}

registerAgentToolService(IRefreshMarketCardTool, RefreshMarketCardTool, { name: 'RefreshMarketCard', domain: 'marketCard' });
