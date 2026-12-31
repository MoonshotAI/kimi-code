import type { ApprovalResponse } from '@moonshot-ai/kimi-code-sdk';

import { ReverseRpcController } from '#/tui/reverse-rpc/base-controller';
import type { ApprovalPanelData } from '#/tui/reverse-rpc/types';

export class ApprovalController extends ReverseRpcController<
  ApprovalPanelData,
  ApprovalResponse
> {
  protected createCancelResponse(reason: string): ApprovalResponse {
    return { decision: 'cancelled', feedback: reason };
  }
}
