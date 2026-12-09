import { registerAgentToolService } from '#/agent/toolRegistry/toolContribution';
import { marketDataErrorMessage } from '#/app/marketCards/kimiDatasource';
import { IMarketCardService } from '#/app/marketCards/marketCardService';
import { ISessionContext } from '#/session/sessionContext/sessionContext';
import { toInputJsonSchema } from '#/tool/input-schema';
import { literalRulePattern } from '#/tool/rule-match';
import type { ToolExecution } from '#/tool/toolContract';

import { CreateMarketCardInputSchema, ICreateMarketCardTool, type CreateMarketCardInput } from './create-market-card';
import DESCRIPTION from './create-market-card.md?raw';
import { marketCardToolKey, marketCardToolResult } from './marketCardToolResult';

export class CreateMarketCardTool implements ICreateMarketCardTool {
  declare readonly _serviceBrand: undefined;

  readonly name = 'CreateMarketCard';
  readonly description = DESCRIPTION;
  readonly parameters = toInputJsonSchema(CreateMarketCardInputSchema);

  constructor(
    @ISessionContext private readonly session: ISessionContext,
    @IMarketCardService private readonly cards: IMarketCardService,
  ) {}

  resolveExecution(args: CreateMarketCardInput): ToolExecution {
    const parsed = CreateMarketCardInputSchema.safeParse(args);
    if (!parsed.success) {
      return { isError: true, output: 'Invalid market card input. Provide a security code, a valid YYYY-MM-DD date, and an adjustment.' };
    }

    const { security_code, requested_date, adjustment, title } = parsed.data;
    const detail = { security_code, requested_date, adjustment, ...(title === undefined ? {} : { title }) };
    const summary = `Save a market card for ${security_code} on ${requested_date}`;

    return {
      description: summary,
      display: { kind: 'generic', summary, detail },
      approvalRule: literalRulePattern(this.name, JSON.stringify(detail)),
      execute: async ({ toolCallId, signal }) => {
        signal.throwIfAborted();
        const { sessionId, workspaceId } = this.session;
        try {
          const accepted = await this.cards.create(workspaceId, {
            securityCode: security_code,
            requestedDate: requested_date,
            adjustment,
            ...(title === undefined ? {} : { title }),
            sourceSessionId: sessionId,
            idempotencyKey: marketCardToolKey(sessionId, toolCallId),
          }, signal);
          return marketCardToolResult(workspaceId, accepted);
        } catch (error) {
          signal.throwIfAborted();
          return { isError: true, output: marketDataErrorMessage(error) ?? 'The market card could not be saved.' };
        }
      },
    };
  }
}

registerAgentToolService(ICreateMarketCardTool, CreateMarketCardTool, { name: 'CreateMarketCard', domain: 'marketCard' });
