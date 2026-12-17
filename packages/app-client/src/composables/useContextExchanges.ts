import type {
  ReadRequestOptions,
  SessionContextExchangeDetail,
  SessionContextExchangesResponse,
} from '@moonshot-ai/app-core/api';

import { getClientApi } from '../client/api';

export function useContextExchanges() {
  return {
    listExchanges(sessionId: string, options?: ReadRequestOptions): Promise<SessionContextExchangesResponse> {
      return getClientApi().getSessionContextExchanges(sessionId, undefined, options);
    },
    getExchangeDetail(
      sessionId: string,
      exchangeId: string,
      options?: ReadRequestOptions,
    ): Promise<SessionContextExchangeDetail> {
      return getClientApi().getSessionContextExchangeDetail(sessionId, exchangeId, undefined, options);
    },
  };
}
